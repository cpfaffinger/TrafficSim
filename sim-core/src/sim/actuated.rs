//! Vehicle-actuated and Smart City adaptive signal control (#82).
//!
//! Controllers are grouped into coordinated junction clusters (signal nodes linked by short
//! internal links, e.g. dual carriageways and ramp interchanges) so every node in a junction
//! switches in lockstep while always-green clearance groups (`:ga`) remain continuously green.
//!
//! Each phase monitors its external approach / turn-lane detectors (measuring presence, queue
//! length, vehicle count, fill ratio and wait time). In `Smart` mode, main through corridors
//! hold priority and rest in green, empty turn/ramp phases are skipped, green times adapt
//! dynamically to live queue fill levels, and full turn lanes trigger spillback relief.

use std::collections::{BTreeMap, BTreeSet, VecDeque};

use serde::Serialize;

use super::junction::road_class_rank;
use super::{SimLogKind, Simulation};
use crate::config::{SignalControlConfig, SignalMode, SignalNodeOverride};
use crate::network::{NONE, Network};
use crate::package::{RoadClass, Turn};
use crate::signals::SignalState;

/// Maximum link length (m) considered internal to a single coordinated signal cluster.
const CLUSTER_LINK_MAX_M: f64 = 45.0;
/// Speed threshold (m/s) below which a vehicle counts as queued on a detector lane.
const SENSOR_QUEUE_SPEED: f64 = 2.0;
/// Maximum storage reference length (m) used to normalize lane fill ratio into [0, 1].
const MAX_STORAGE_REF_M: f64 = 120.0;
/// Anti-starvation wait threshold (s) in Smart mode.
const MAX_STARVATION_WAIT_S: f64 = 45.0;
/// Minimum interval (s) between repeated spillback log entries for the same lane.
const SPILLBACK_LOG_COOLDOWN_S: f64 = 15.0;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum PhaseRole {
    Main,
    Secondary,
    Turn,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Stage {
    Green,
    Amber,
    AllRed,
}

/// Live sensor reading of one monitored approach or turn lane.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DetectorTelemetry {
    pub link_id: String,
    pub lane_index: u32,
    pub phase_index: usize,
    pub is_turn_lane: bool,
    pub occupied: bool,
    pub vehicles_in_zone: u32,
    pub queue_vehicles: u32,
    pub queue_meters: f64,
    /// Estimated storage utilization in `[0.0, 1.0]`.
    pub fill_ratio: f64,
    pub max_wait: f64,
    pub detector_length: f64,
}

/// Live per-phase telemetry inside a signal cluster.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PhaseTelemetry {
    pub index: usize,
    pub role: PhaseRole,
    pub active: bool,
    pub has_call: bool,
    pub queue_vehicles: u32,
    pub max_fill_ratio: f64,
    pub max_wait: f64,
    pub planned_green: f64,
    pub groups: Vec<String>,
}

/// Live status of one signalised junction cluster (for 3D Smart City overlays, dashboard & debug).
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SmartSignalTelemetry {
    pub id: String,
    pub nodes: Vec<String>,
    pub position: [f64; 3],
    pub mode: &'static str,
    pub phase_index: usize,
    pub phase_count: usize,
    pub phase_role: PhaseRole,
    pub stage: Stage,
    pub elapsed: f64,
    pub min_green: f64,
    pub effective_max_green: f64,
    pub estimated_switch_in: Option<f64>,
    pub next_phase_index: usize,
    pub decision_reason: String,
    pub switches: u64,
    pub gap_outs: u64,
    pub max_outs: u64,
    pub skipped_phases: u64,
    pub phases: Vec<PhaseTelemetry>,
    pub detectors: Vec<DetectorTelemetry>,
}

#[derive(Debug, Clone, Copy, PartialEq)]
struct LaneReading {
    lane: u32,
    phase_index: usize,
    is_turn_lane: bool,
    occupied: bool,
    vehicles_in_zone: u32,
    queue_vehicles: u32,
    queue_meters: f64,
    fill_ratio: f64,
    max_wait: f64,
}

#[derive(Debug, Clone, PartialEq)]
pub(super) struct Controller {
    /// Cluster identifier (lexicographically smallest node id in the cluster).
    pub id: String,
    /// Node indices belonging to this cluster.
    nodes: Vec<u32>,
    /// Centroid of the cluster nodes in package ENU coordinates.
    position: [f64; 3],
    /// Whether this controller actively overrides fixed-time signals.
    pub active: bool,
    /// Active strategy (`Actuated` or `Smart`) when `active` is true.
    mode: SignalMode,
    /// Groups per phase (sorted group indices).
    phases: Vec<Vec<u32>>,
    /// Groups that span the entire cycle (`:ga`) and stay continuously green.
    always_green: Vec<u32>,
    /// Role of each phase (`Main`, `Secondary`, `Turn`).
    roles: Vec<PhaseRole>,
    /// Planned green duration (s) of each phase from the static signal plan.
    planned_green: Vec<f64>,
    /// Start time (s within cycle) of each phase in the static signal plan.
    planned_start: Vec<f64>,
    /// Cycle duration (s) of the static plan.
    cycle: f64,
    /// Offset (s) of the static plan.
    offset: f64,
    /// Detector lanes per phase: `(lane_id, is_turn_lane)`.
    detectors: Vec<Vec<(u32, bool)>>,
    amber: Vec<f64>,
    /// Effective timing parameters for this cluster (after applying per-node overrides).
    min_green: f64,
    max_green: f64,
    extension: f64,
    turn_max_green: f64,
    priority_bias: f64,
    detector_length: f64,
    all_red: f64,
    spillback_threshold: f64,
    pub phase: usize,
    next_phase: usize,
    stage: Stage,
    pub since: f64,
    last_detection: f64,
    /// Calls per phase in the current step (reused buffer).
    calls: Vec<bool>,
    /// Live metrics cached from the last update for UI telemetry & debugging.
    effective_max_green: f64,
    estimated_switch_in: Option<f64>,
    decision_reason: &'static str,
    last_spillback_log: BTreeMap<u32, f64>,
    /// Completed phases (for statistics).
    pub switches: u64,
    pub gap_outs: u64,
    pub max_outs: u64,
    pub skipped_phases: u64,
}

fn is_always_green_group(id: &str, green: &[(f64, f64)], cycle: f64) -> bool {
    if id.ends_with(":ga") {
        return true;
    }
    green.len() == 1 && green[0].0 <= 0.05 && green[0].1 >= cycle - 0.05
}

fn is_turn_movement(t: Turn) -> bool {
    matches!(
        t,
        Turn::Left | Turn::SharpLeft | Turn::Reverse | Turn::Right | Turn::SharpRight
    )
}

fn is_link_class(c: RoadClass) -> bool {
    matches!(
        c,
        RoadClass::MotorwayLink
            | RoadClass::TrunkLink
            | RoadClass::PrimaryLink
            | RoadClass::SecondaryLink
            | RoadClass::TertiaryLink
    )
}

fn is_turn_only_lane(net: &Network, lane: u32) -> bool {
    let out = net.lane_outgoing(lane);
    if out.is_empty() {
        return false;
    }
    out.iter()
        .all(|&c| is_turn_movement(net.connectors[c as usize].turn))
}

/// Groups signal controllers linked by short roads (<= `CLUSTER_LINK_MAX_M`) into coordinated
/// clusters. Isolated controllers become clusters of size 1.
fn cluster_controllers(net: &Network) -> Vec<Vec<usize>> {
    let plans = &net.signals;
    let n = plans.controllers.len();
    if n == 0 {
        return Vec::new();
    }
    let mut node_to_ctrl: BTreeMap<u32, usize> = BTreeMap::new();
    for (ci, c) in plans.controllers.iter().enumerate() {
        node_to_ctrl.insert(c.node, ci);
    }

    // Build undirected adjacency of short links to find signal nodes within CLUSTER_LINK_MAX_M.
    let mut short_adj: BTreeMap<u32, Vec<(u32, f64)>> = BTreeMap::new();
    for link in &net.links {
        if link.length <= CLUSTER_LINK_MAX_M {
            short_adj
                .entry(link.from)
                .or_default()
                .push((link.to, link.length));
            short_adj
                .entry(link.to)
                .or_default()
                .push((link.from, link.length));
        }
    }

    let mut parent: Vec<usize> = (0..n).collect();
    fn find(parent: &mut [usize], mut x: usize) -> usize {
        while parent[x] != x {
            parent[x] = parent[parent[x]];
            x = parent[x];
        }
        x
    }
    let union = |parent: &mut [usize], a: usize, b: usize| {
        let (ra, rb) = (find(parent, a), find(parent, b));
        if ra != rb {
            parent[rb] = ra;
        }
    };

    for (ci, ctrl) in plans.controllers.iter().enumerate() {
        let start = ctrl.node;
        let mut queue = VecDeque::from([(start, 0.0)]);
        let mut best_dist: BTreeMap<u32, f64> = BTreeMap::from([(start, 0.0)]);
        while let Some((u, d)) = queue.pop_front() {
            if let Some(neighbors) = short_adj.get(&u) {
                for &(v, len) in neighbors {
                    let nd = d + len;
                    if nd > CLUSTER_LINK_MAX_M {
                        continue;
                    }
                    if best_dist.get(&v).is_some_and(|&prev| prev <= nd) {
                        continue;
                    }
                    best_dist.insert(v, nd);
                    if let Some(&cj) = node_to_ctrl.get(&v) {
                        union(&mut parent, ci, cj);
                    }
                    queue.push_back((v, nd));
                }
            }
        }
    }

    let mut groups: BTreeMap<usize, Vec<usize>> = BTreeMap::new();
    for ci in 0..n {
        groups.entry(find(&mut parent, ci)).or_default().push(ci);
    }
    let mut clusters: Vec<Vec<usize>> = groups.into_values().collect();
    for c in &mut clusters {
        c.sort_by(|&a, &b| {
            net.nodes[plans.controllers[a].node as usize]
                .id
                .cmp(&net.nodes[plans.controllers[b].node as usize].id)
        });
    }
    clusters.sort_by(|a, b| {
        net.nodes[plans.controllers[a[0]].node as usize]
            .id
            .cmp(&net.nodes[plans.controllers[b[0]].node as usize].id)
    });
    clusters
}

struct ExtractedStages {
    phases: Vec<Vec<u32>>,
    always_green: Vec<u32>,
    planned_green: Vec<f64>,
    planned_start: Vec<f64>,
    cycle: f64,
    offset: f64,
}

/// Extracts non-overlapping coordinated stages and always-green groups for a cluster.
fn extract_stages(net: &Network, ctrl_indices: &[usize]) -> ExtractedStages {
    let plans = &net.signals;
    let first = &plans.controllers[ctrl_indices[0]];
    let cycle = first.cycle;
    let offset = first.offset;

    let ctrl_set: BTreeSet<u32> = ctrl_indices.iter().map(|&ci| ci as u32).collect();
    let mut always_green = Vec::new();
    let mut timed_groups = Vec::new();

    for (gi, g) in plans.groups.iter().enumerate() {
        if !ctrl_set.contains(&g.controller) || g.green.is_empty() {
            continue;
        }
        let c = &plans.controllers[g.controller as usize];
        if is_always_green_group(&g.id, &g.green, c.cycle) {
            always_green.push(gi as u32);
        } else {
            timed_groups.push(gi as u32);
        }
    }

    if timed_groups.is_empty() {
        return ExtractedStages {
            phases: Vec::new(),
            always_green,
            planned_green: Vec::new(),
            planned_start: Vec::new(),
            cycle,
            offset,
        };
    }

    // Collect distinct interval breakpoints within [0, cycle].
    let mut pts = Vec::new();
    for &gi in &timed_groups {
        let g = &plans.groups[gi as usize];
        for &(s, e) in &g.green {
            pts.push(s.clamp(0.0, cycle));
            pts.push(e.clamp(0.0, cycle));
        }
    }
    pts.sort_by(f64::total_cmp);
    let mut uniq_pts: Vec<f64> = Vec::new();
    for p in pts {
        if uniq_pts.last().is_none_or(|&prev| (p - prev).abs() > 0.05) {
            uniq_pts.push(p);
        }
    }

    let mut phases: Vec<Vec<u32>> = Vec::new();
    let mut planned_green: Vec<f64> = Vec::new();
    let mut planned_start: Vec<f64> = Vec::new();

    for w in uniq_pts.windows(2) {
        let (a, b) = (w[0], w[1]);
        let dur = b - a;
        if dur <= 0.1 {
            continue;
        }
        let mid = 0.5 * (a + b);
        let active: Vec<u32> = timed_groups
            .iter()
            .copied()
            .filter(|&gi| {
                plans.groups[gi as usize]
                    .green
                    .iter()
                    .any(|&(s, e)| mid >= s && mid < e)
            })
            .collect();
        if active.is_empty() {
            continue;
        }
        if let Some(pos) = phases.iter().position(|p| *p == active) {
            planned_green[pos] += dur;
        } else {
            phases.push(active);
            planned_green.push(dur);
            planned_start.push(a);
        }
    }

    ExtractedStages {
        phases,
        always_green,
        planned_green,
        planned_start,
        cycle,
        offset,
    }
}

fn find_override<'a>(
    net: &Network,
    nodes: &[u32],
    overrides: &'a BTreeMap<String, SignalNodeOverride>,
) -> Option<&'a SignalNodeOverride> {
    for &n in nodes {
        if let Some(o) = overrides.get(&net.nodes[n as usize].id) {
            return Some(o);
        }
    }
    None
}

impl Controller {
    /// Builds controllers for all signal clusters in `net`. Clusters matching `selected` actively
    /// run actuated/smart control; others stay in fixed-time observation mode for telemetry.
    pub(super) fn build_all(
        net: &Network,
        config: &SignalControlConfig,
        selected: impl Fn(&str) -> bool,
    ) -> Vec<Self> {
        let plans = &net.signals;
        let clusters = cluster_controllers(net);
        let mut out = Vec::with_capacity(clusters.len());

        for ctrl_indices in clusters {
            let nodes: Vec<u32> = ctrl_indices
                .iter()
                .map(|&ci| plans.controllers[ci].node)
                .collect();
            let node_set: BTreeSet<u32> = nodes.iter().copied().collect();
            let id = net.nodes[nodes[0] as usize].id.clone();
            let active = nodes.iter().any(|&n| selected(&net.nodes[n as usize].id));

            let (mut pos_x, mut pos_y, mut pos_z) = (0.0, 0.0, 0.0);
            for &n in &nodes {
                let p = net.nodes[n as usize].position;
                pos_x += p[0];
                pos_y += p[1];
                pos_z += p[2];
            }
            let nf = nodes.len().max(1) as f64;
            let position = [pos_x / nf, pos_y / nf, pos_z / nf];

            let ExtractedStages {
                phases,
                always_green,
                planned_green,
                planned_start,
                cycle,
                offset,
            } = extract_stages(net, &ctrl_indices);
            if phases.is_empty() {
                continue;
            }

            // Detect protected lag stages (whose active groups are a strict subset of another stage).
            let is_subset: Vec<bool> = phases
                .iter()
                .enumerate()
                .map(|(i, pi)| {
                    phases
                        .iter()
                        .enumerate()
                        .any(|(j, pj)| i != j && pi.len() < pj.len() && pi.iter().all(|g| pj.contains(g)))
                })
                .collect();

            // Collect detector lanes per phase, preferring external cluster approaches.
            let detectors: Vec<Vec<(u32, bool)>> = phases
                .iter()
                .enumerate()
                .map(|(pi, phase_groups)| {
                    let mut external = Vec::new();
                    let mut all_lanes = Vec::new();
                    for k in &net.connectors {
                        if k.signal_group == NONE || !phase_groups.contains(&k.signal_group) {
                            continue;
                        }
                        let link = &net.links[k.from_link as usize];
                        all_lanes.push(k.from_lane);
                        if !node_set.contains(&link.from) {
                            external.push(k.from_lane);
                        }
                    }
                    let mut chosen = if external.is_empty() { all_lanes } else { external };
                    chosen.sort_unstable();
                    chosen.dedup();
                    // Protected lag stage: watch only dedicated turn lanes when present so through
                    // vehicles do not hold open the turn-only lag phase.
                    if is_subset[pi] {
                        let turn_only: Vec<u32> = chosen
                            .iter()
                            .copied()
                            .filter(|&l| is_turn_only_lane(net, l))
                            .collect();
                        if !turn_only.is_empty() {
                            chosen = turn_only;
                        }
                    }
                    chosen
                        .into_iter()
                        .map(|l| {
                            let link = &net.links[net.lanes[l as usize].link as usize];
                            let turn_lane = is_turn_only_lane(net, l) || is_link_class(link.road_class);
                            (l, turn_lane)
                        })
                        .collect()
                })
                .collect();

            // Classify phase roles: highest-rank through stage(s) = Main, subset/turn-only = Turn, rest = Secondary.
            let scores: Vec<(u8, bool, bool)> = detectors
                .iter()
                .enumerate()
                .map(|(pi, dets)| {
                    let max_rank = dets
                        .iter()
                        .map(|&(l, _)| {
                            road_class_rank(net.links[net.lanes[l as usize].link as usize].road_class)
                        })
                        .max()
                        .unwrap_or(0);
                    let has_through = dets.iter().any(|&(l, _)| {
                        let link = &net.links[net.lanes[l as usize].link as usize];
                        !is_link_class(link.road_class)
                            && net
                                .lane_outgoing(l)
                                .iter()
                                .any(|&c| net.connectors[c as usize].turn == Turn::Through)
                    });
                    let all_turn = !dets.is_empty() && dets.iter().all(|&(_, t)| t);
                    (max_rank, has_through, is_subset[pi] || all_turn)
                })
                .collect();
            let best_main = scores
                .iter()
                .filter(|s| !s.2)
                .map(|s| (s.0, s.1))
                .max()
                .or_else(|| scores.iter().map(|s| (s.0, s.1)).max())
                .unwrap_or((0, false));
            let roles: Vec<PhaseRole> = scores
                .iter()
                .enumerate()
                .map(|(pi, &(rank, through, turn_like))| {
                    if is_subset[pi] {
                        PhaseRole::Turn
                    } else if (rank, through) == best_main && !turn_like {
                        PhaseRole::Main
                    } else if turn_like {
                        PhaseRole::Turn
                    } else {
                        PhaseRole::Secondary
                    }
                })
                .collect();

            let amber = phases
                .iter()
                .map(|p| {
                    p.iter()
                        .map(|&g| plans.groups[g as usize].amber)
                        .fold(0.0, f64::max)
                })
                .collect();

            let ov = find_override(net, &nodes, &config.overrides);
            let mode = ov.and_then(|o| o.mode).unwrap_or(config.mode);
            let min_green = ov.and_then(|o| o.min_green).unwrap_or(config.min_green);
            let max_green = ov
                .and_then(|o| o.max_green)
                .unwrap_or(config.max_green)
                .max(min_green);
            let extension = ov.and_then(|o| o.extension).unwrap_or(config.extension);
            let priority_bias = ov.and_then(|o| o.priority_bias).unwrap_or(config.priority_bias);
            let turn_max_green = ov.and_then(|o| o.turn_max_green).unwrap_or(config.turn_max_green);

            let initial_phase = roles.iter().position(|&r| r == PhaseRole::Main).unwrap_or(0);

            out.push(Self {
                id,
                nodes,
                position,
                active,
                mode,
                calls: vec![false; phases.len()],
                phases,
                always_green,
                roles,
                planned_green,
                planned_start,
                cycle,
                offset,
                detectors,
                amber,
                min_green,
                max_green,
                extension,
                turn_max_green,
                priority_bias,
                detector_length: config.detector_length,
                all_red: config.all_red,
                spillback_threshold: config.spillback_threshold,
                phase: initial_phase,
                next_phase: initial_phase,
                stage: Stage::Green,
                since: 0.0,
                last_detection: 0.0,
                effective_max_green: max_green,
                estimated_switch_in: None,
                decision_reason: if active { "resting_main" } else { "fixed_plan" },
                last_spillback_log: BTreeMap::new(),
                switches: 0,
                gap_outs: 0,
                max_outs: 0,
                skipped_phases: 0,
            });
        }
        out
    }

    /// Aspect of every group of this controller (only called when `self.active` is true).
    pub(super) fn write_states(&self, out: &mut [SignalState]) {
        if !self.active {
            return;
        }
        for phase in &self.phases {
            for &g in phase {
                out[g as usize] = SignalState::Red;
            }
        }
        match self.stage {
            Stage::Green => {
                for &g in &self.phases[self.phase] {
                    out[g as usize] = SignalState::Green;
                }
            }
            Stage::Amber => {
                let next = &self.phases[self.next_phase];
                for &g in &self.phases[self.phase] {
                    // Groups continuing into the next stage (e.g. left-turn lag) keep green.
                    out[g as usize] = if next.contains(&g) {
                        SignalState::Green
                    } else {
                        SignalState::Amber
                    };
                }
            }
            Stage::AllRed => {
                let next = &self.phases[self.next_phase];
                for &g in &self.phases[self.phase] {
                    if next.contains(&g) {
                        out[g as usize] = SignalState::Green;
                    }
                }
            }
        }
        for &g in &self.always_green {
            out[g as usize] = SignalState::Green;
        }
    }

    fn role_limits(&self, role: PhaseRole) -> (f64, f64, f64, f64) {
        if self.mode == SignalMode::Actuated {
            return (self.min_green, self.max_green, self.extension, 1.0);
        }
        match role {
            PhaseRole::Main => {
                let min_g = self.min_green.max(10.0).min(self.max_green);
                let max_g = (self.max_green * self.priority_bias).clamp(min_g, 90.0);
                let ext = (self.extension * 1.15).clamp(1.5, 6.0);
                (min_g, max_g, ext, 1.0 * self.priority_bias)
            }
            PhaseRole::Secondary => {
                let min_g = self.min_green.clamp(4.0, 6.0);
                let max_g = self
                    .turn_max_green
                    .max(self.max_green * 0.45)
                    .min(self.max_green * 0.6)
                    .max(min_g);
                let ext = (self.extension * 0.85).clamp(1.5, 4.0);
                (min_g, max_g, ext, 0.55)
            }
            PhaseRole::Turn => {
                let min_g = self.min_green.clamp(3.0, 4.0);
                let max_g = self.turn_max_green.min(self.max_green).max(min_g);
                let ext = self.extension.clamp(1.2, 2.0);
                (min_g, max_g, ext, 0.45)
            }
        }
    }

    fn choose_next_phase(&self, calls: &[bool], fills: &[f64], waits: &[f64]) -> Option<(usize, u64)> {
        let n = self.phases.len();
        if n <= 1 {
            return None;
        }
        if self.mode == SignalMode::Actuated {
            for k in 1..=n {
                let idx = (self.phase + k) % n;
                if calls[idx] {
                    let skipped = if k > 1 { (k - 1) as u64 } else { 0 };
                    return Some((idx, skipped));
                }
            }
            return None;
        }

        // Smart mode: rank waiting phases by spillback urgency, anti-starvation, queue fill and role priority.
        let mut best: Option<(usize, f64)> = None;
        for idx in 0..n {
            if idx == self.phase || !calls[idx] {
                continue;
            }
            let (_, _, _, weight) = self.role_limits(self.roles[idx]);
            let spillback = if fills[idx] >= self.spillback_threshold {
                3.0 + fills[idx]
            } else {
                0.0
            };
            let starvation = if waits[idx] >= MAX_STARVATION_WAIT_S {
                4.0
            } else {
                waits[idx] / 30.0
            };
            let score = spillback + starvation + weight * (1.0 + 2.0 * fills[idx]);
            if best.is_none_or(|(_, s)| score > s) {
                best = Some((idx, score));
            }
        }
        best.map(|(target, _)| {
            // Count empty phases skipped between current and target in plan order.
            let mut skipped = 0u64;
            let mut k = (self.phase + 1) % n;
            while k != target {
                if !calls[k] {
                    skipped += 1;
                }
                k = (k + 1) % n;
            }
            (target, skipped)
        })
    }
}

impl Simulation {
    /// Measures sensor telemetry on one lane: presence in detector zone, queue length/count,
    /// storage fill ratio and lead vehicle wait time.
    fn sample_detector_lane(
        &self,
        lane: u32,
        phase_index: usize,
        is_turn_lane: bool,
        det_len: f64,
    ) -> LaneReading {
        let len = self.net.seg_length[lane as usize];
        let zone_start = (len - det_len).max(0.0);
        let mut vehicles_in_zone = 0u32;
        let mut queue_vehicles = 0u32;
        let mut queue_back = len;
        let mut max_wait = 0.0_f64;
        let mut in_queue = true;

        for &j in &self.seg_vehicles[lane as usize] {
            let v = &self.vehicles[j as usize];
            if v.pos >= zone_start {
                vehicles_in_zone += 1;
            }
            if v.wait > max_wait {
                max_wait = v.wait;
            }
            if in_queue && v.speed < SENSOR_QUEUE_SPEED && queue_back - v.pos <= 20.0 {
                queue_vehicles += 1;
                queue_back = (v.pos - v.params.length).max(0.0);
            } else {
                in_queue = false;
            }
        }

        let queue_meters = if queue_vehicles > 0 {
            (len - queue_back).clamp(0.0, len)
        } else {
            0.0
        };
        let storage_ref = len.clamp(12.0, MAX_STORAGE_REF_M);
        let fill_ratio = (queue_meters / storage_ref).clamp(0.0, 1.0);

        LaneReading {
            lane,
            phase_index,
            is_turn_lane,
            occupied: vehicles_in_zone > 0,
            vehicles_in_zone,
            queue_vehicles,
            queue_meters,
            fill_ratio,
            max_wait,
        }
    }

    /// Advances all active actuated/smart controllers and overwrites their groups' aspects.
    pub(super) fn update_actuated(&mut self) {
        if self.actuated.is_empty() {
            return;
        }
        let t = self.time;
        let mut controllers = std::mem::take(&mut self.actuated);
        for c in &mut controllers {
            if !c.active {
                continue;
            }
            let n_phases = c.phases.len();
            let mut phase_fills = vec![0.0_f64; n_phases];
            let mut phase_waits = vec![0.0_f64; n_phases];
            let mut phase_queues = vec![0u32; n_phases];

            for (pi, dets) in c.detectors.iter().enumerate() {
                let mut any_call = false;
                for &(lane, is_turn) in dets {
                    let r = self.sample_detector_lane(lane, pi, is_turn, c.detector_length);
                    if r.occupied {
                        any_call = true;
                    }
                    phase_fills[pi] = phase_fills[pi].max(r.fill_ratio);
                    phase_waits[pi] = phase_waits[pi].max(r.max_wait);
                    phase_queues[pi] += r.queue_vehicles;

                    if c.mode == SignalMode::Smart
                        && is_turn
                        && r.fill_ratio >= c.spillback_threshold
                        && c.last_spillback_log
                            .get(&lane)
                            .is_none_or(|&prev| t - prev >= SPILLBACK_LOG_COOLDOWN_S)
                    {
                        c.last_spillback_log.insert(lane, t);
                        let info = &self.net.lanes[lane as usize];
                        let link_id = self.net.links[info.link as usize].id.clone();
                        self.push_log(
                            SimLogKind::SpillbackAlert,
                            serde_json::json!({
                                "cluster": c.id,
                                "link": link_id,
                                "lane": info.index,
                                "fillRatio": (r.fill_ratio * 100.0).round() / 100.0,
                                "queueMeters": (r.queue_meters * 10.0).round() / 10.0,
                                "queueVehicles": r.queue_vehicles,
                            }),
                        );
                    }
                }
                c.calls[pi] = any_call;
            }

            let elapsed = t - c.since;
            let active_role = c.roles[c.phase];
            let (min_green, phase_max_green, extension, _) = c.role_limits(active_role);

            let conflicting = c.calls.iter().enumerate().any(|(k, &x)| x && k != c.phase);
            let other_spillback =
                (0..n_phases).any(|k| k != c.phase && c.calls[k] && phase_fills[k] >= c.spillback_threshold);
            let other_starving =
                (0..n_phases).any(|k| k != c.phase && c.calls[k] && phase_waits[k] >= MAX_STARVATION_WAIT_S);

            let effective_max = if c.mode == SignalMode::Smart {
                let mut eff =
                    min_green + (phase_max_green - min_green) * (0.40 + 0.60 * phase_fills[c.phase]);
                if active_role == PhaseRole::Main && (other_spillback || other_starving) {
                    // Prevent turn-lane / ramp spillback from choking the network, while keeping
                    // a solid main-road green window.
                    let relief_cap = (min_green + 20.0).max(phase_max_green * 0.55);
                    eff = eff.min(relief_cap.min(phase_max_green));
                }
                if active_role != PhaseRole::Main {
                    let main_fill = c
                        .roles
                        .iter()
                        .enumerate()
                        .filter(|&(_, &r)| r == PhaseRole::Main)
                        .map(|(k, _)| phase_fills[k])
                        .fold(0.0_f64, f64::max);
                    if phase_fills[c.phase] >= c.spillback_threshold {
                        // Saturated ramp/turn bay: allow a full discharge burst up to 1.35x cap.
                        eff = (phase_max_green * 1.35).min(c.max_green * 0.65);
                    } else if main_fill >= 0.45 {
                        eff =
                            min_green + (phase_max_green - min_green) * (0.25 + 0.75 * phase_fills[c.phase]);
                    }
                }
                eff.clamp(min_green, (c.max_green * c.priority_bias).clamp(min_green, 90.0))
            } else {
                phase_max_green
            };
            c.effective_max_green = effective_max;

            match c.stage {
                Stage::Green => {
                    if c.calls[c.phase] {
                        c.last_detection = t;
                    }
                    let gap_out = t - c.last_detection >= extension;
                    let max_out = elapsed >= effective_max;
                    let main_phase = c.roles.iter().position(|&r| r == PhaseRole::Main);
                    let return_to_main = c.mode == SignalMode::Smart
                        && !conflicting
                        && active_role != PhaseRole::Main
                        && main_phase.is_some_and(|m| m != c.phase)
                        && elapsed >= min_green
                        && gap_out;

                    if return_to_main {
                        let target = main_phase.unwrap();
                        c.next_phase = target;
                        c.gap_outs += 1;
                        c.decision_reason = "return_to_main";
                        c.estimated_switch_in = Some(0.0);
                        self.log_signal_switch(
                            c,
                            c.phase,
                            target,
                            "return_to_main",
                            elapsed,
                            &phase_queues,
                            &phase_fills,
                        );
                        c.stage = Stage::Amber;
                        c.since = t;
                    } else if conflicting && elapsed >= min_green && (gap_out || max_out) {
                        let (target, skipped) = c
                            .choose_next_phase(&c.calls, &phase_fills, &phase_waits)
                            .unwrap_or(((c.phase + 1) % n_phases, 0));
                        c.next_phase = target;
                        c.skipped_phases += skipped;
                        let reason = if gap_out {
                            c.gap_outs += 1;
                            "gap_out"
                        } else if other_spillback && active_role == PhaseRole::Main {
                            c.max_outs += 1;
                            "spillback_relief"
                        } else {
                            c.max_outs += 1;
                            "max_out"
                        };
                        c.decision_reason = reason;
                        c.estimated_switch_in = Some(0.0);
                        self.log_signal_switch(
                            c,
                            c.phase,
                            target,
                            reason,
                            elapsed,
                            &phase_queues,
                            &phase_fills,
                        );
                        c.stage = Stage::Amber;
                        c.since = t;
                    } else if !conflicting {
                        c.next_phase = main_phase.unwrap_or(c.phase);
                        if active_role == PhaseRole::Main || c.mode == SignalMode::Actuated {
                            c.decision_reason = "resting_main";
                            c.estimated_switch_in = None;
                        } else {
                            let rem_min = (min_green - elapsed).max(0.0);
                            let rem_gap = if c.calls[c.phase] {
                                (effective_max - elapsed).max(0.0)
                            } else {
                                (extension - (t - c.last_detection)).max(0.0)
                            };
                            c.decision_reason = "clearing_turn_lane";
                            c.estimated_switch_in = Some(rem_min.max(rem_gap));
                        }
                    } else {
                        c.next_phase = c
                            .choose_next_phase(&c.calls, &phase_fills, &phase_waits)
                            .map_or((c.phase + 1) % n_phases, |(idx, _)| idx);
                        let rem_min = (min_green - elapsed).max(0.0);
                        let rem_max = (effective_max - elapsed).max(0.0);
                        let rem_gap = if c.calls[c.phase] {
                            rem_max
                        } else {
                            (extension - (t - c.last_detection)).max(0.0)
                        };
                        c.estimated_switch_in = Some(rem_min.max(rem_gap.min(rem_max)));
                        c.decision_reason = if elapsed < min_green {
                            "min_green"
                        } else if other_spillback && active_role == PhaseRole::Main {
                            "spillback_priority"
                        } else if !c.calls[c.phase] {
                            "gap_out_imminent"
                        } else if phase_queues[c.phase] > 0 {
                            "discharging_queue"
                        } else {
                            "extending"
                        };
                    }
                }
                Stage::Amber => {
                    let rem = (c.amber[c.phase] - elapsed).max(0.0);
                    c.estimated_switch_in = Some(rem + c.all_red);
                    c.decision_reason = "amber_clearance";
                    if elapsed >= c.amber[c.phase] {
                        c.stage = Stage::AllRed;
                        c.since = t;
                    }
                }
                Stage::AllRed => {
                    let rem = (c.all_red - elapsed).max(0.0);
                    c.estimated_switch_in = Some(rem);
                    c.decision_reason = "all_red_clearance";
                    if elapsed >= c.all_red {
                        // Re-evaluate target in case calls changed during clearance; keep planned target if still valid.
                        let target = if c.calls[c.next_phase] || c.roles[c.next_phase] == PhaseRole::Main {
                            c.next_phase
                        } else {
                            c.choose_next_phase(&c.calls, &phase_fills, &phase_waits)
                                .map_or((c.phase + 1) % n_phases, |(idx, _)| idx)
                        };
                        c.phase = target;
                        c.stage = Stage::Green;
                        c.since = t;
                        c.last_detection = t;
                        c.switches += 1;
                    }
                }
            }
            c.write_states(&mut self.signal_state);
        }
        self.actuated = controllers;
    }

    #[allow(clippy::too_many_arguments)]
    fn log_signal_switch(
        &mut self,
        c: &Controller,
        from_phase: usize,
        to_phase: usize,
        reason: &str,
        green_duration: f64,
        queues: &[u32],
        fills: &[f64],
    ) {
        self.push_log(
            SimLogKind::SignalSwitch,
            serde_json::json!({
                "cluster": c.id,
                "mode": match c.mode { SignalMode::Smart => "smart", SignalMode::Actuated => "actuated" },
                "fromPhase": from_phase,
                "toPhase": to_phase,
                "fromRole": c.roles[from_phase],
                "toRole": c.roles[to_phase],
                "reason": reason,
                "greenDuration": (green_duration * 10.0).round() / 10.0,
                "queues": queues,
                "fillRatios": fills.iter().map(|f| (f * 100.0).round() / 100.0).collect::<Vec<_>>(),
            }),
        );
    }

    /// Live telemetry for every signal cluster in the network (both Smart/Actuated and Fixed-Time).
    pub fn smart_signals_telemetry(&self) -> Vec<SmartSignalTelemetry> {
        let mut out = Vec::with_capacity(self.actuated.len());
        let t = self.time;
        for c in &self.actuated {
            let mut detectors = Vec::new();
            let mut phase_queues = vec![0u32; c.phases.len()];
            let mut phase_fills = vec![0.0_f64; c.phases.len()];
            let mut phase_waits = vec![0.0_f64; c.phases.len()];
            let mut phase_calls = vec![false; c.phases.len()];

            for (pi, dets) in c.detectors.iter().enumerate() {
                for &(lane, is_turn) in dets {
                    let r = self.sample_detector_lane(lane, pi, is_turn, c.detector_length);
                    if r.occupied {
                        phase_calls[pi] = true;
                    }
                    phase_queues[pi] += r.queue_vehicles;
                    phase_fills[pi] = phase_fills[pi].max(r.fill_ratio);
                    phase_waits[pi] = phase_waits[pi].max(r.max_wait);
                    let lane_info = &self.net.lanes[lane as usize];
                    detectors.push(DetectorTelemetry {
                        link_id: self.net.links[lane_info.link as usize].id.clone(),
                        lane_index: lane_info.index,
                        phase_index: pi,
                        is_turn_lane: is_turn,
                        occupied: r.occupied,
                        vehicles_in_zone: r.vehicles_in_zone,
                        queue_vehicles: r.queue_vehicles,
                        queue_meters: (r.queue_meters * 10.0).round() / 10.0,
                        fill_ratio: (r.fill_ratio * 1000.0).round() / 1000.0,
                        max_wait: (r.max_wait * 10.0).round() / 10.0,
                        detector_length: c.detector_length,
                    });
                }
            }

            let (
                phase_index,
                stage,
                elapsed,
                min_green,
                effective_max,
                est_switch,
                next_phase,
                reason,
                mode_str,
            ) = if c.active {
                let (mg, _, _, _) = c.role_limits(c.roles[c.phase]);
                (
                    c.phase,
                    c.stage,
                    (t - c.since).max(0.0),
                    mg,
                    c.effective_max_green,
                    c.estimated_switch_in,
                    c.next_phase,
                    c.decision_reason,
                    match c.mode {
                        SignalMode::Smart => "smart",
                        SignalMode::Actuated => "actuated",
                    },
                )
            } else {
                // Derive live state & countdown from the fixed-time schedule.
                let local = (t - c.offset).rem_euclid(c.cycle);
                let mut active_pi = 0usize;
                let mut st = Stage::AllRed;
                let mut el = 0.0;
                let mut rem = 0.0;
                let mut found = false;
                for pi in 0..c.phases.len() {
                    let s = c.planned_start[pi];
                    let g = c.planned_green[pi];
                    let a = c.amber[pi];
                    if local >= s && local < s + g {
                        active_pi = pi;
                        st = Stage::Green;
                        el = local - s;
                        rem = (s + g - local).max(0.0);
                        found = true;
                        break;
                    }
                    if local >= s + g && local < s + g + a {
                        active_pi = pi;
                        st = Stage::Amber;
                        el = local - (s + g);
                        rem = (s + g + a - local).max(0.0);
                        found = true;
                        break;
                    }
                }
                if !found {
                    // In all-red between phases: find next phase start.
                    let mut best_dt = c.cycle;
                    for pi in 0..c.phases.len() {
                        let dt = (c.planned_start[pi] - local).rem_euclid(c.cycle);
                        if dt < best_dt {
                            best_dt = dt;
                            active_pi = (pi + c.phases.len() - 1) % c.phases.len();
                        }
                    }
                    rem = best_dt;
                }
                let next_pi = (active_pi + 1) % c.phases.len();
                (
                    active_pi,
                    st,
                    el,
                    c.planned_green[active_pi],
                    c.planned_green[active_pi],
                    Some(rem),
                    next_pi,
                    "fixed_plan",
                    "fixed",
                )
            };

            let phases = c
                .phases
                .iter()
                .enumerate()
                .map(|(pi, groups)| PhaseTelemetry {
                    index: pi,
                    role: c.roles[pi],
                    active: pi == phase_index && stage == Stage::Green,
                    has_call: phase_calls[pi],
                    queue_vehicles: phase_queues[pi],
                    max_fill_ratio: (phase_fills[pi] * 1000.0).round() / 1000.0,
                    max_wait: (phase_waits[pi] * 10.0).round() / 10.0,
                    planned_green: c.planned_green[pi],
                    groups: groups
                        .iter()
                        .map(|&g| self.net.signals.groups[g as usize].id.clone())
                        .collect(),
                })
                .collect();

            out.push(SmartSignalTelemetry {
                id: c.id.clone(),
                nodes: c
                    .nodes
                    .iter()
                    .map(|&n| self.net.nodes[n as usize].id.clone())
                    .collect(),
                position: c.position,
                mode: mode_str,
                phase_index,
                phase_count: c.phases.len(),
                phase_role: c.roles[phase_index],
                stage,
                elapsed: (elapsed * 10.0).round() / 10.0,
                min_green,
                effective_max_green: (effective_max * 10.0).round() / 10.0,
                estimated_switch_in: est_switch.map(|x| (x * 10.0).round() / 10.0),
                next_phase_index: next_phase,
                decision_reason: reason.to_string(),
                switches: c.switches,
                gap_outs: c.gap_outs,
                max_outs: c.max_outs,
                skipped_phases: c.skipped_phases,
                phases,
                detectors,
            });
        }
        out
    }

    pub fn smart_signals_json(&self) -> String {
        serde_json::to_string(&self.smart_signals_telemetry()).unwrap_or_else(|_| "[]".into())
    }
}
