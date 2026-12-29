using TrafficSim.Domain.Geo;
using TrafficSim.Domain.Osm;

namespace TrafficSim.Domain.Network.Compilation;

/// <summary>
/// Compiles raw OSM road data into the lane graph (ADR-0009, ADR-0016): ways are split at junctions and
/// clipped to the area, each driving direction becomes a link with lanes, junctions get a control type,
/// connectors and conflict zones, signalised junctions a fixed-time plan.
/// </summary>
public static class NetworkCompiler
{
    public static RoadNetwork Compile(OsmDataSet data, BoundingBox area, CompilerOptions? options = null, CompilerOverrides? overrides = null)
    {
        ArgumentNullException.ThrowIfNull(area);
        return Compile(data, GeoPolygon.FromBoundingBox(area), options, overrides);
    }

    /// <summary>Compiles the roads inside <paramref name="area"/>; ways are clipped at its edge (#110).</summary>
    public static RoadNetwork Compile(OsmDataSet data, GeoPolygon area, CompilerOptions? options = null, CompilerOverrides? overrides = null)
    {
        ArgumentNullException.ThrowIfNull(data);
        ArgumentNullException.ThrowIfNull(area);
        return new Compilation(data, area, options ?? new CompilerOptions(), overrides ?? new CompilerOverrides()).Run();
    }

    private enum Sign
    {
        None,
        GiveWay,
        Stop,
    }

    private sealed record Piece(int Index, OsmWay Way, RoadClass RoadClass, string StartKey, string EndKey, IReadOnlyList<Vec3> Points, IReadOnlyList<long?> NodeIds);

    private sealed class GraphNode
    {
        public required string Key { get; init; }

        public required long? OsmId { get; init; }

        public required Vec3 Position { get; set; }

        public IReadOnlyDictionary<string, string> Tags { get; init; } = OsmTags.Empty;

        public bool Synthetic { get; init; }

        /// <summary>Dead end where a road dropped by the road selection continued (#131): a boundary.</summary>
        public bool Cut { get; set; }

        public bool SignalNearby { get; set; }

        /// <summary>A signal on this way joint was moved to the junction just ahead of it (#135).</summary>
        public bool SignalMoved { get; set; }

        public NetworkNode? Node { get; set; }

        public List<Piece> Pieces { get; } = [];

        public List<Link> Incoming { get; } = [];

        public List<Link> Outgoing { get; } = [];

        public double TrimRadius { get; set; }
    }

    private sealed class Compilation(OsmDataSet data, GeoPolygon polygon, CompilerOptions options, CompilerOverrides overrides)
    {
        private readonly Dictionary<Link, (long? Start, long? End)> _neighbours = [];
        private readonly BoundingBox area = polygon.Bounds;
        private readonly LocalTangentPlane _plane = new(polygon.Bounds.Center);
        private List<Vec3> _clip = [];
        private readonly Dictionary<string, GraphNode> _nodes = new(StringComparer.Ordinal);
        private readonly Dictionary<string, GraphNode> _byNodeId = new(StringComparer.Ordinal);
        private readonly Dictionary<string, Link> _linkById = new(StringComparer.Ordinal);
        private readonly List<Piece> _pieces = [];
        private readonly Dictionary<Link, Piece> _pieceOf = [];
        private readonly Dictionary<Link, Sign> _approachSigns = [];
        private readonly Dictionary<Link, double> _bothWaysGap = [];
        private readonly List<Link> _links = [];
        private readonly List<Connector> _connectors = [];
        private readonly List<SignalController> _signals = [];
        private int _ignoredSigns;


        public RoadNetwork Run()
        {
            _clip = polygon.Ring.Select(p => _plane.ToLocal(p)).Select(p => new Vec3(p.East, p.North)).ToList();

            var allRoads = data.Ways
                .Where(w => RoadClasses.TryParse(Tags.Get(w.Tags, "highway"), out _) && Tags.Get(w.Tags, "area") != "yes")
                .OrderBy(w => w.Id)
                .ToList();
            var roadWays = allRoads.Where(w => Selected(w)).ToList();
            BuildPieces(roadWays);
            MarkCuts(allRoads.Where(w => !Selected(w)));
            MarkClippedEnds(roadWays.Where(w => !Closed(w)).ToList());
            PruneStubs();
            GroundFreeBridges();
            AssignNodeIds();
            BuildLinks();
            CaptureSignsAndSignals();
            DecideControls();
            SignaliseInnerNodes();
            BuildGeometry();
            BuildConnectors();
            ShiftBranches();
            BuildConflicts();
            BuildSignalPlans();
            AssignEndSigns();
            var nodes = _nodes.Values.Select(n => n.Node!).OrderBy(n => int.Parse(n.Id.AsSpan(1), System.Globalization.CultureInfo.InvariantCulture)).ToList();
            var crossings = CrossingRule.Build(data, nodes, _links, _connectors, _signals);

            var network = new RoadNetwork
            {
                Origin = _plane.Origin,
                Area = area,
                Polygon = polygon.IsRectangle ? null : polygon,
                OsmTimestamp = data.DataTimestamp,
                Nodes = nodes,
                Links = _links,
                Connectors = _connectors,
                Signals = _signals,
                IgnoredSigns = _ignoredSigns,
                Terrain = options.Terrain,
                Crossings = crossings,
            };
            TransitRule.Apply(network, data);
            return network;
        }

        // ---------------------------------------------------------------- pieces (split + clip)

        private void BuildPieces(List<OsmWay> ways)
        {
            var uses = new Dictionary<long, int>();
            foreach (var way in ways)
            {
                foreach (var id in way.NodeIds.Distinct())
                {
                    uses[id] = uses.GetValueOrDefault(id) + 1;
                }
            }

            foreach (var way in ways)
            {
                RoadClasses.TryParse(Tags.Get(way.Tags, "highway"), out var roadClass);
                if (AccessRule.ForWay(way.Tags, roadClass).Allowed == VehicleClasses.None)
                {
                    continue;
                }

                var ids = way.NodeIds;
                var points = ids.Select(id => ToLocal(data.Nodes[id])).ToList();
                var cumulative = new double[points.Count];
                for (var i = 1; i < points.Count; i++)
                {
                    cumulative[i] = cumulative[i - 1] + (points[i] - points[i - 1]).PlanarLength;
                }

                var split = new SortedSet<int> { 0, ids.Count - 1 };
                for (var i = 1; i < ids.Count - 1; i++)
                {
                    var tags = data.Nodes[ids[i]].Tags;
                    if (uses[ids[i]] > 1 || Tags.Get(tags, "highway") == "mini_roundabout" || Tags.Get(tags, "railway") == "level_crossing")
                    {
                        split.Add(i);
                    }
                }

                // Mid-block signals (far from any junction) become their own controlled node.
                var structural = split.ToList();
                for (var i = 1; i < ids.Count - 1; i++)
                {
                    if (split.Contains(i) || (Tags.Get(data.Nodes[ids[i]].Tags, "highway") != "traffic_signals" && !CrossingRule.IsSignalisedCrossing(data.Nodes[ids[i]].Tags)))
                    {
                        continue;
                    }

                    var nearest = structural.Min(s => Math.Abs(cumulative[s] - cumulative[i]));
                    if (nearest > options.SignalCaptureMetres)
                    {
                        split.Add(i);
                    }
                }

                var cuts = split.ToList();
                for (var c = 1; c < cuts.Count; c++)
                {
                    var range = Enumerable.Range(cuts[c - 1], cuts[c] - cuts[c - 1] + 1).ToList();
                    ClipAndAdd(way, roadClass, range.Select(i => points[i]).ToList(), range.Select(i => (long?)ids[i]).ToList());
                }
            }
        }

        /// <summary>
        /// Clips a way piece to the area polygon segment by segment: every crossing with the polygon edge
        /// splits a segment, so segments passing through the area without an inner vertex are kept too.
        /// </summary>
        private void ClipAndAdd(OsmWay way, RoadClass roadClass, List<Vec3> points, List<long?> ids)
        {
            var current = new List<Vec3>();
            var currentIds = new List<long?>();
            for (var i = 0; i < points.Count - 1; i++)
            {
                var a = points[i];
                var b = points[i + 1];
                var ts = Crossings(a, b);
                for (var k = 0; k < ts.Count - 1; k++)
                {
                    var (t0, t1) = (ts[k], ts[k + 1]);
                    if (t1 - t0 < 1e-9)
                    {
                        continue;
                    }

                    if (Inside(a + ((b - a) * ((t0 + t1) / 2))))
                    {
                        if (current.Count == 0)
                        {
                            current.Add(t0 == 0 ? a : a + ((b - a) * t0));
                            currentIds.Add(t0 == 0 ? ids[i] : null);
                        }

                        current.Add(t1 == 1 ? b : a + ((b - a) * t1));
                        currentIds.Add(t1 == 1 ? ids[i + 1] : null);
                    }
                    else if (current.Count > 0)
                    {
                        Emit(way, roadClass, current, currentIds);
                        current = [];
                        currentIds = [];
                    }
                }
            }

            if (current.Count >= 2)
            {
                Emit(way, roadClass, current, currentIds);
            }
        }

        /// <summary>Sorted segment parameters 0, crossings with the polygon edge, 1.</summary>
        private List<double> Crossings(Vec3 from, Vec3 to)
        {
            var result = new List<double> { 0, 1 };
            for (int i = 0, j = _clip.Count - 1; i < _clip.Count; j = i++)
            {
                var p = _clip[j];
                var q = _clip[i];
                var d = ((to.X - from.X) * (q.Y - p.Y)) - ((to.Y - from.Y) * (q.X - p.X));
                if (Math.Abs(d) < 1e-12)
                {
                    continue;
                }

                var t = (((p.X - from.X) * (q.Y - p.Y)) - ((p.Y - from.Y) * (q.X - p.X))) / d;
                var u = (((p.X - from.X) * (to.Y - from.Y)) - ((p.Y - from.Y) * (to.X - from.X))) / d;
                if (t > 0 && t < 1 && u >= 0 && u <= 1)
                {
                    result.Add(t);
                }
            }

            result.Sort();
            return result;
        }

        private void Emit(OsmWay way, RoadClass roadClass, List<Vec3> points, List<long?> ids)
        {
            if (points.Count < 2 || Polyline.PlanarLength(points) < 0.5)
            {
                return;
            }

            var index = _pieces.Count;
            var start = NodeKey(way, index, ids[0], points[0], "s");
            var end = NodeKey(way, index, ids[^1], points[^1], "e");
            if (start == end)
            {
                // A closed way between two identical split nodes: split once more in the middle.
                var mid = points.Count / 2;
                if (mid == 0 || mid == points.Count - 1)
                {
                    return;
                }

                Emit(way, roadClass, points.Take(mid + 1).ToList(), ids.Take(mid + 1).ToList());
                Emit(way, roadClass, points.Skip(mid).ToList(), ids.Skip(mid).ToList());
                return;
            }

            var piece = new Piece(index, way, roadClass, start, end, points, ids);
            _pieces.Add(piece);
            _nodes[start].Pieces.Add(piece);
            _nodes[end].Pieces.Add(piece);
        }

        private bool Selected(OsmWay way)
        {
            if (options.Roads == RoadSelection.All || overrides.KeptWays.Contains(way.Id))
            {
                return true;
            }

            RoadClasses.TryParse(Tags.Get(way.Tags, "highway"), out var c);
            return c is RoadClass.Motorway or RoadClass.MotorwayLink or RoadClass.Trunk or RoadClass.TrunkLink
                || (options.Roads == RoadSelection.Major && c is RoadClass.Primary or RoadClass.PrimaryLink);
        }

        /// <summary>
        /// Where a dropped road (#131) met a kept one that ends there, e.g. a ramp leading into the local
        /// network, the end is a network boundary: traffic enters and leaves there instead of turning.
        /// </summary>
        /// <summary>
        /// Dead ends where OSM goes on beyond the area (#155: Prague, Wilsonova: the node lay exactly on the area
        /// edge, the ways going on were clipped to nothing and the main road ended in a dead end): the node is
        /// part of further road ways, or lies inside its way. Such a dead end is a cut, a boundary.
        /// </summary>
        /// <summary>Layers of bridge pieces with no road at ground level beneath them (#157).</summary>
        private readonly Dictionary<Piece, int> _groundedLayer = [];

        /// <summary>The layer a piece is built at: its OSM layer, or 0 for a bridge grounded by #157.</summary>
        private int LayerOf(Piece piece) =>
            _groundedLayer.TryGetValue(piece, out var layer) ? layer : GradeSeparationRule.Parse(piece.Way.Tags).Layer;

        /// <summary>
        /// Bridges are raised only over roads at ground level (#157: A1 at St. Poelten imported with motorways
        /// only rose 6 m over nothing and back at every bridge): a raised piece that crosses no piece at a lower
        /// layer of at least 0 stays at ground level. A road below mapped as a tunnel separates itself.
        /// </summary>
        private void GroundFreeBridges()
        {
            var layers = _pieces.ToDictionary(p => p, p => GradeSeparationRule.Parse(p.Way.Tags).Layer);
            static (double MinX, double MinY, double MaxX, double MaxY) Box(IReadOnlyList<Vec3> points) =>
                (points.Min(p => p.X), points.Min(p => p.Y), points.Max(p => p.X), points.Max(p => p.Y));
            var boxes = _pieces.ToDictionary(p => p, p => Box(p.Points));
            foreach (var bridge in _pieces.Where(p => layers[p] > 0))
            {
                var a = boxes[bridge];
                var over = _pieces.Any(q =>
                {
                    if (layers[q] >= layers[bridge] || layers[q] < 0)
                    {
                        return false;
                    }

                    var c = boxes[q];
                    return c.MinX <= a.MaxX && c.MaxX >= a.MinX && c.MinY <= a.MaxY && c.MaxY >= a.MinY && Polyline.Crosses(bridge.Points, q.Points);
                });
                if (!over)
                {
                    _groundedLayer[bridge] = 0;
                }
            }
        }

        /// <summary>No vehicle may use the way: it is no road going on behind a dead end.</summary>
        private static bool Closed(OsmWay way)
        {
            RoadClasses.TryParse(Tags.Get(way.Tags, "highway"), out var roadClass);
            return AccessRule.ForWay(way.Tags, roadClass).Allowed == VehicleClasses.None;
        }

        private void MarkClippedEnds(List<OsmWay> roads)
        {
            var ways = new Dictionary<long, int>();
            var inner = new HashSet<long>();
            foreach (var w in roads)
            {
                foreach (var id in w.NodeIds.Distinct())
                {
                    ways[id] = ways.GetValueOrDefault(id) + 1;
                }

                for (var i = 1; i < w.NodeIds.Count - 1; i++)
                {
                    inner.Add(w.NodeIds[i]);
                }
            }

            foreach (var g in _nodes.Values.Where(g => g.OsmId is { } id && g.Pieces.Count == 1 && !g.Synthetic
                         && (ways.GetValueOrDefault(id) >= 2 || inner.Contains(id))))
            {
                g.Cut = true;
            }
        }

        private void MarkCuts(IEnumerable<OsmWay> dropped)
        {
            var nodes = dropped.SelectMany(w => w.NodeIds).ToHashSet();
            foreach (var g in _nodes.Values.Where(g => g.OsmId is { } id && nodes.Contains(id) && g.Pieces.Count == 1))
            {
                g.Cut = true;
            }
        }

        /// <summary>
        /// Drops short dead-end stubs of minor roads (#127): OSM often maps the first metres of a driveway or
        /// parking entrance as a service road whose rest is not a road we import. Such a stub leads nowhere,
        /// yet makes its node a junction with turning traffic. Repeated, so chains of stubs go too; longer
        /// dead ends (cul-de-sacs) and major roads stay.
        /// </summary>
        private void PruneStubs()
        {
            var minor = new HashSet<RoadClass> { RoadClass.Service, RoadClass.Residential, RoadClass.LivingStreet, RoadClass.Unclassified, RoadClass.Road };
            bool removed;
            do
            {
                removed = false;
                foreach (var piece in _pieces.ToList())
                {
                    if (!minor.Contains(piece.RoadClass) || Polyline.PlanarLength(piece.Points) >= options.StubMetres)
                    {
                        continue;
                    }

                    var (start, end) = (_nodes[piece.StartKey], _nodes[piece.EndKey]);
                    bool DeadEnd(GraphNode n) => !n.Synthetic && !n.Cut && n.Pieces.Count == 1;
                    if ((DeadEnd(start) && end.Pieces.Count > 1) || (DeadEnd(end) && start.Pieces.Count > 1))
                    {
                        _pieces.Remove(piece);
                        start.Pieces.Remove(piece);
                        end.Pieces.Remove(piece);
                        removed = true;
                    }
                }
            }
            while (removed);

            foreach (var key in _nodes.Where(kv => kv.Value.Pieces.Count == 0).Select(kv => kv.Key).ToList())
            {
                _nodes.Remove(key);
            }
        }

        private string NodeKey(OsmWay way, int pieceIndex, long? osmId, Vec3 position, string suffix)
        {
            if (osmId is { } id)
            {
                var key = $"o{id.ToString(System.Globalization.CultureInfo.InvariantCulture)}";
                if (!_nodes.ContainsKey(key))
                {
                    _nodes[key] = new GraphNode { Key = key, OsmId = id, Position = position, Tags = data.Nodes[id].Tags };
                }

                return key;
            }

            var synthetic = string.Create(System.Globalization.CultureInfo.InvariantCulture, $"b{way.Id}_{pieceIndex}_{suffix}");
            _nodes[synthetic] = new GraphNode { Key = synthetic, OsmId = null, Position = position, Synthetic = true };
            return synthetic;
        }

        private bool Inside(Vec3 p)
        {
            var inside = false;
            for (int i = 0, j = _clip.Count - 1; i < _clip.Count; j = i++)
            {
                var (a, b) = (_clip[i], _clip[j]);
                if ((a.Y > p.Y) != (b.Y > p.Y) && p.X < ((b.X - a.X) * (p.Y - a.Y) / (b.Y - a.Y)) + a.X)
                {
                    inside = !inside;
                }
            }

            return inside;
        }

        private Vec3 ToLocal(OsmNode node)
        {
            var p = _plane.ToLocal(node.Location);
            return new Vec3(p.East, p.North);
        }

        private void AssignNodeIds()
        {
            var ordered = _nodes.Values
                .Where(n => n.Pieces.Count > 0)
                .OrderBy(n => n.Synthetic)
                .ThenBy(n => n.OsmId ?? 0)
                .ThenBy(n => n.Key, StringComparer.Ordinal)
                .ToList();
            foreach (var key in _nodes.Keys.Where(k => _nodes[k].Pieces.Count == 0).ToList())
            {
                _nodes.Remove(key);
            }

            for (var i = 0; i < ordered.Count; i++)
            {
                ordered[i].Node = new NetworkNode
                {
                    Id = $"n{i.ToString(System.Globalization.CultureInfo.InvariantCulture)}",
                    OsmId = ordered[i].OsmId,
                    Position = ordered[i].Position,
                    Control = ordered[i].Synthetic || ordered[i].Cut ? NodeControl.Boundary : NodeControl.None,
                };
                _byNodeId[ordered[i].Node!.Id] = ordered[i];
            }
        }

        // ---------------------------------------------------------------- links and lanes

        private void BuildLinks()
        {
            foreach (var piece in _pieces)
            {
                var tags = piece.Way.Tags;
                var layout = LaneLayoutRule.Resolve(tags, piece.RoadClass);
                Link? forward = null;
                Link? backward = null;
                if (layout.OneWay != OneWay.Backward)
                {
                    forward = CreateLink(piece, layout, TravelDirection.Forward);
                }

                if (layout.OneWay != OneWay.Forward)
                {
                    backward = CreateLink(piece, layout, TravelDirection.Backward);
                }

                if (forward is not null && backward is not null)
                {
                    forward.OppositeLinkId = backward.Id;
                    backward.OppositeLinkId = forward.Id;
                }
            }
        }

        private Link CreateLink(Piece piece, LaneLayout layout, TravelDirection direction)
        {
            var tags = piece.Way.Tags;
            var id = $"l{_links.Count.ToString(System.Globalization.CultureInfo.InvariantCulture)}";
            var n = layout.For(direction);
            var assumed = new SortedSet<string>(StringComparer.Ordinal);
            if (layout.Assumed)
            {
                assumed.Add("lanes");
            }

            var (speed, speedAssumed) = SpeedLimitParser.ForWay(tags, piece.RoadClass, direction);
            if (speedAssumed)
            {
                assumed.Add("speedLimit");
            }

            var (wayAllowed, through) = AccessRule.ForWay(tags, piece.RoadClass);
            var turns = Tags.GetLanes(tags, "turn", direction, layout.OneWay, n);
            var speeds = Tags.GetLanes(tags, "maxspeed", direction, layout.OneWay, n);
            var bus = Tags.GetLanes(tags, "bus", direction, layout.OneWay, n) ?? Tags.GetLanes(tags, "psv", direction, layout.OneWay, n);
            var hgv = Tags.GetLanes(tags, "hgv", direction, layout.OneWay, n);
            var access = Tags.GetLanes(tags, "motor_vehicle", direction, layout.OneWay, n) ?? Tags.GetLanes(tags, "access", direction, layout.OneWay, n);
            var widths = Tags.GetLanes(tags, "width", direction, layout.OneWay, n);
            var change = Tags.GetLanes(tags, "change", direction, layout.OneWay, n);

            var defaultWidth = RoadClasses.DefaultLaneWidth(piece.RoadClass);
            var totalLanes = layout.Forward + layout.Backward + layout.BothWays;
            var widthPerLane = ParseDouble(Tags.Get(tags, "width")) is { } w && w / totalLanes is var pl && pl is >= 2.2 and <= 5 ? pl : (double?)null;
            if (widths is null && widthPerLane is null)
            {
                assumed.Add("width");
            }

            var lanes = Enumerable.Range(0, n).Select(i => new Lane
            {
                LinkId = id,
                Index = i,
                Width = ParseDouble(widths?[i]) is { } lw and >= 1.5 and <= 6 ? lw : widthPerLane ?? defaultWidth,
                SpeedLimit = SpeedLimitParser.ParseKmh(speeds?[i]) is { } ls and > 0 ? ls * SpeedLimitParser.KmhToMs : speed,
                Allowed = AccessRule.ForLane(wayAllowed, bus?[i], hgv?[i], access?[i]),
                Turns = TurnLanesParser.ParseLane(turns?[i]),
            }).ToList();

            var (_, structure) = GradeSeparationRule.Parse(tags);
            var layer = LayerOf(piece);
            var link = new Link
            {
                Id = id,
                OsmWayId = piece.Way.Id,
                From = _nodes[direction == TravelDirection.Forward ? piece.StartKey : piece.EndKey].Node!.Id,
                To = _nodes[direction == TravelDirection.Forward ? piece.EndKey : piece.StartKey].Node!.Id,
                RoadClass = piece.RoadClass,
                Name = Tags.Get(tags, "name") ?? Tags.Get(tags, "ref"),
                Layer = layer,
                Structure = structure,
                Roundabout = Tags.Get(tags, "junction") is "roundabout" or "circular",
                ThroughTraffic = through,
                SpeedLimit = speed,
                Geometry = direction == TravelDirection.Forward ? piece.Points : Polyline.Reverse(piece.Points),
                Lanes = lanes,
                Boundaries = LaneChangeRule.Boundaries(change, Tags.GetDirectional(tags, "change", direction), n),
                LeftEdge = LaneChangeRule.LeftEdge(tags, layout.OneWay, direction, layout.Forward, layout.Backward),
                Assumed = assumed,
                Limits = VehicleLimitParser.ForWay(tags, direction),
            };
            _links.Add(link);
            _linkById[id] = link;
            _pieceOf[link] = piece;
            _bothWaysGap[link] = layout.OneWay == OneWay.No ? layout.BothWays * defaultWidth / 2 : -1;
            _neighbours[link] = direction == TravelDirection.Forward
                ? (piece.NodeIds[1], piece.NodeIds[^2])
                : (piece.NodeIds[^2], piece.NodeIds[1]);
            link.OsmAfterFrom = _neighbours[link].Start;
            link.OsmForward = direction == TravelDirection.Forward;
            var nodes = piece.NodeIds.Zip(piece.Points, (id, p) => new OsmNodeRef(id, p)).ToList();
            link.OsmNodes = direction == TravelDirection.Forward ? nodes : Enumerable.Reverse(nodes).ToList();
            link.OsmBeforeTo = _neighbours[link].End;
            var startKey = direction == TravelDirection.Forward ? piece.StartKey : piece.EndKey;
            var endKey = direction == TravelDirection.Forward ? piece.EndKey : piece.StartKey;
            _nodes[startKey].Outgoing.Add(link);
            _nodes[endKey].Incoming.Add(link);
            return link;
        }

        private static double? ParseDouble(string? value) =>
            double.TryParse(value?.Replace(" m", string.Empty, StringComparison.Ordinal), System.Globalization.NumberStyles.Float,
                System.Globalization.CultureInfo.InvariantCulture, out var d) && d > 0 ? d : null;

        // ---------------------------------------------------------------- junction control

        private GraphNode NodeByKey(string key) => _nodes[key];

        private void CaptureSignsAndSignals()
        {
            foreach (var piece in _pieces)
            {
                var cumulative = 0.0;
                var total = Polyline.PlanarLength(piece.Points);
                for (var i = 0; i < piece.Points.Count; i++)
                {
                    if (i > 0)
                    {
                        cumulative += (piece.Points[i] - piece.Points[i - 1]).PlanarLength;
                    }

                    if (i == 0 || i == piece.Points.Count - 1 || piece.NodeIds[i] is not { } osmId)
                    {
                        continue;
                    }

                    var tags = data.Nodes[osmId].Tags;
                    var highway = Tags.Get(tags, "highway");
                    var toStart = cumulative;
                    var toEnd = total - cumulative;
                    var signs = SignRule.NodeSigns(tags);
                    if (highway == "traffic_signals")
                    {
                        // A signal facing one direction controls only the junction ahead of it (#139).
                        var facing = SignalFacing(tags);
                        if (facing != false && toEnd <= options.SignalCaptureMetres && !SignalsSuppressed(NodeByKey(piece.EndKey)))
                        {
                            NodeByKey(piece.EndKey).SignalNearby = true;
                        }

                        if (facing != true && toStart <= options.SignalCaptureMetres && !SignalsSuppressed(NodeByKey(piece.StartKey)))
                        {
                            NodeByKey(piece.StartKey).SignalNearby = true;
                        }
                    }
                    else if ((signs & (SignKinds.Stop | SignKinds.GiveWay)) != 0)
                    {
                        var sign = (signs & SignKinds.Stop) != 0 ? Sign.Stop : Sign.GiveWay;
                        var towardsEnd = SignRule.Direction(tags) ?? (toEnd <= toStart);
                        if (!AttachSign(piece, towardsEnd, towardsEnd ? toEnd : toStart, sign))
                        {
                            _ignoredSigns++;
                        }
                    }
                }
            }

            // Signs on the node where two ways join: the way ahead of the sign leads to its junction.
            foreach (var g in _nodes.Values.Where(g => g.Pieces.Count == 2 && g.Node!.Control != NodeControl.Boundary
                         && Tags.Get(g.Tags, "highway") != "traffic_signals"
                         && (SignRule.NodeSigns(g.Tags) & (SignKinds.Stop | SignKinds.GiveWay)) != 0))
            {
                var sign = (SignRule.NodeSigns(g.Tags) & SignKinds.Stop) != 0 ? Sign.Stop : Sign.GiveWay;
                var facing = SignRule.Direction(g.Tags);
                var ahead = g.Pieces
                    .Where(p => facing is not { } f || f == (p.StartKey == g.Key))
                    .OrderBy(p => Polyline.PlanarLength(p.Points))
                    .FirstOrDefault();
                if (ahead is null || !AttachSign(ahead, ahead.StartKey == g.Key, Polyline.PlanarLength(ahead.Points), sign))
                {
                    _ignoredSigns++;
                }
            }

            // A signal on the node where two ways join (#135: Linz, the approach way ends at the signal, a short
            // way crosses the junction) controls the junctions just ahead of it like a signal inside a way.
            foreach (var g in _nodes.Values.Where(g => g.Pieces.Count == 2 && Tags.Get(g.Tags, "highway") == "traffic_signals" && !SignalsSuppressed(g)))
            {
                var facing = SignalFacing(g.Tags);
                foreach (var piece in g.Pieces)
                {
                    // Ahead of a forward signal lies the end of the piece starting at the signal (#139).
                    var ahead = piece.StartKey == g.Key;
                    if (facing is { } f && f != ahead)
                    {
                        continue;
                    }

                    var other = NodeByKey(ahead ? piece.EndKey : piece.StartKey);
                    if (other.Pieces.Count >= 3 && other.Node!.Control != NodeControl.Boundary && !SignalsSuppressed(other)
                        && Polyline.PlanarLength(piece.Points) <= options.SignalCaptureMetres)
                    {
                        other.SignalNearby = true;
                        g.SignalMoved = true;
                    }
                }
            }
        }

        /// <summary>
        /// Attaches a stop/give-way sign to the approach of the next junction in travel direction, following
        /// the road across plain joints (#102). False when no junction lies within the capture distance.
        /// </summary>
        private bool AttachSign(Piece piece, bool towardsEnd, double distance, Sign sign)
        {
            var current = piece;
            var forward = towardsEnd;
            for (var hops = 0; hops < 20 && distance <= options.SignCaptureMetres; hops++)
            {
                var target = NodeByKey(forward ? current.EndKey : current.StartKey);
                if (target.Pieces.Count >= 3 || target.Node!.Control == NodeControl.Boundary || target.Pieces.Count == 1)
                {
                    if (target.Pieces.Count < 3)
                    {
                        return false;
                    }

                    var piece2 = current;
                    foreach (var link in target.Incoming.Where(l => _pieceOf[l] == piece2))
                    {
                        _approachSigns[link] = sign;
                    }

                    return true;
                }

                var next = target.Pieces.First(p => p != current);
                forward = next.StartKey == target.Key;
                distance += Polyline.PlanarLength(next.Points);
                current = next;
            }

            return false;
        }

        /// <summary>
        /// Junction nodes inside a signalised junction (#149): a junction whose every approach comes from a signal
        /// node through links shorter than <see cref="CompilerOptions.SignalChainMetres"/> (directly, or through
        /// further such inner nodes) is part of that junction and follows its phases, instead of making one green
        /// stream give way to another. A junction with an approach of its own (#126: a ramp joining between two
        /// signals) keeps its priority rules.
        /// </summary>
        private void SignaliseInnerNodes()
        {
            bool Fed(Link link, int depth, HashSet<string> path)
            {
                var from = _byNodeId[link.From];
                if (from.Node!.Control == NodeControl.Signal)
                {
                    return link.Length < options.SignalChainMetres;
                }

                return depth > 0
                    && link.Length < options.SignalChainMetres
                    && from.Node.Control is NodeControl.Priority or NodeControl.RightBeforeLeft or NodeControl.None
                    && from.Incoming.Count > 0
                    && path.Add(from.Node.Id)
                    && from.Incoming.All(l => Fed(l, depth - 1, path));
            }

            foreach (var g in _nodes.Values.Where(g => g.Node!.Control is NodeControl.Priority or NodeControl.RightBeforeLeft && g.Pieces.Count >= 3 && !SignalsSuppressed(g)))
            {
                if (g.Incoming.Count > 0 && g.Incoming.All(l => Fed(l, 3, [g.Node!.Id])))
                {
                    g.Node!.Control = NodeControl.Signal;
                }
            }
        }

        /// <summary>Direction a signal faces along its way: true = forward, false = backward, null = both or unknown.</summary>
        private static bool? SignalFacing(IReadOnlyDictionary<string, string> tags) =>
            (Tags.Get(tags, "traffic_signals:direction") ?? Tags.Get(tags, "direction")) switch
            {
                "forward" => true,
                "backward" => false,
                _ => null,
            };

        private static bool SignalsSuppressed(GraphNode g) => Tags.Get(g.Tags, "trafficsim:signals") == "no";

        private void DecideControls()
        {
            foreach (var g in _nodes.Values)
            {
                var node = g.Node!;
                if (node.Control == NodeControl.Boundary)
                {
                    continue;
                }

                var tags = g.Tags;
                var highway = Tags.Get(tags, "highway");
                var degree = g.Pieces.Count;
                // Only roundabouts give the ring priority; on a circular junction (junction=circular) the
                // roundabout rule does not apply (#136).
                var ring = g.Pieces.Count(p => Tags.Get(p.Way.Tags, "junction") == "roundabout");
                var circular = g.Pieces.Any(p => Tags.Get(p.Way.Tags, "junction") == "circular");
                var nodeSigns = SignRule.NodeSigns(tags);
                var priorityRoad = g.Pieces.Any(p => SignRule.IsPriorityRoad(p.Way.Tags));
                if (((highway == "traffic_signals" || (degree <= 2 && CrossingRule.IsSignalisedCrossing(tags))) && !SignalsSuppressed(g) && !g.SignalMoved) || g.SignalNearby)
                {
                    node.Control = NodeControl.Signal;
                }
                else if (highway == "mini_roundabout" || (ring > 0 && ring < degree))
                {
                    node.Control = NodeControl.Roundabout;
                }
                else if (Tags.Get(tags, "railway") == "level_crossing")
                {
                    node.Control = NodeControl.LevelCrossing;
                }
                else if (degree <= 2)
                {
                    node.Control = NodeControl.None;
                }
                else if ((nodeSigns & SignKinds.Stop) != 0 && Tags.Get(tags, "stop") == "all")
                {
                    node.Control = NodeControl.AllWayStop;
                }
                else if ((circular || g.Pieces.All(p => RoadClasses.IsMinorStreet(p.RoadClass)))
                         && (nodeSigns & (SignKinds.Stop | SignKinds.GiveWay)) == 0
                         && !priorityRoad
                         && g.Incoming.All(l => _approachSigns.GetValueOrDefault(l) == Sign.None))
                {
                    node.Control = NodeControl.RightBeforeLeft;
                }
                else
                {
                    node.Control = NodeControl.Priority;
                }
            }
        }

        // ---------------------------------------------------------------- geometry

        private void BuildGeometry()
        {
            // Node levels and elevations (grade separation, ADR-0016).
            foreach (var g in _nodes.Values)
            {
                var level = GradeSeparationRule.NodeLevel(g.Pieces.Select(LayerOf));
                g.Position = g.Position.WithZ(GradeSeparationRule.Elevation(level) + ElevationRule.Ground(options.Terrain, g.Position));
                g.Node!.Position = g.Position;
                var junction = (g.Node.Control is not (NodeControl.None or NodeControl.Boundary or NodeControl.LevelCrossing) && g.Pieces.Count >= 3)
                               || g.Node.Control == NodeControl.Roundabout;
                g.TrimRadius = junction
                    ? Math.Clamp(g.Incoming.Concat(g.Outgoing).Max(l => RoadHalfWidth(l)) + 1.0, 3, 20)
                    : 0;
            }

            LimitTightRoundabouts();
            var trims = EndTrims();
            foreach (var link in _links)
            {
                var from = _byNodeId[link.From];
                var to = _byNodeId[link.To];
                var layerZ = GradeSeparationRule.Elevation(link.Layer);
                // Terrain under the grade-separation profile (ADR-0018); identical to ADR-0016 without terrain.
                var full = ElevationRule.Apply(
                    link.Geometry,
                    from.Position.Z - ElevationRule.Ground(options.Terrain, from.Position),
                    to.Position.Z - ElevationRule.Ground(options.Terrain, to.Position),
                    layerZ,
                    options.Terrain,
                    ElevationRule.FollowsTerrain(link.Structure, link.Layer));
                var length = Polyline.PlanarLength(full);
                var rs = trims.GetValueOrDefault((link, true), from.TrimRadius);
                var re = trims.GetValueOrDefault((link, false), to.TrimRadius);
                if (rs + re > length - 1)
                {
                    var scale = Math.Max(0, (length - 1) / Math.Max(rs + re, 1e-9));
                    rs *= scale;
                    re *= scale;
                }

                var trimmed = rs > 0 || re > 0 ? Polyline.Slice(full, rs, length - re) : full;
                link.Geometry = trimmed;
                LayLanes(link);

                if (to.Node!.Control == NodeControl.Signal && link.Lanes.Count > 1)
                {
                    link.NoLaneChangeZone = Math.Min(options.SolidApproachMetres, link.Length * 0.5);
                    link.Assumed.Add("noLaneChangeZone");
                }
            }
        }

        /// <summary>Lane centrelines of a link from its centreline.</summary>
        private void LayLanes(Link link)
        {
            link.Geometry = Polyline.CleanEnds(link.Geometry);
            var gap = _bothWaysGap[link];
            var leftEdge = gap >= 0 ? gap : -link.TotalWidth / 2;
            var leftOf = 0.0;
            foreach (var lane in link.Lanes.OrderByDescending(l => l.Index))
            {
                var offset = leftEdge + leftOf + (lane.Width / 2);
                lane.Geometry = Polyline.Offset(link.Geometry, offset);
                leftOf += lane.Width;
            }
        }

        /// <summary>
        /// Shifts the branches of forks and merges (#146) once the movements are known: turns are classified on the
        /// OSM centrelines, only the drawn lanes and the connector curves between them move. Also enforces a minimum
        /// lateral clearance between adjacent same-level branches so crooked OSM ramps never clip into the main road.
        /// </summary>
        private void ShiftBranches()
        {
            // Freeze the branch order before easing the centre lines. On short ramps the
            // shift can reverse the local angle and would send the clearance correction
            // across the main carriageway if the arms were sorted a second time.
            var layouts = new List<BranchLayout>();
            var shifts = BranchShifts(layouts);
            var moved = new HashSet<string>(StringComparer.Ordinal);
            foreach (var link in shifts.Keys.Select(k => k.Link).Distinct())
            {
                var start = shifts.GetValueOrDefault((link, true));
                var end = shifts.GetValueOrDefault((link, false));
                if (Math.Abs(start) < 0.01 && Math.Abs(end) < 0.01)
                {
                    continue;
                }

                var length = Polyline.PlanarLength(link.Geometry);
                var singleEnd = Math.Abs(start) < 0.01 || Math.Abs(end) < 0.01;
                var taper = Math.Min(BranchTaperMetres, (singleEnd ? 1.0 : 0.45) * length);
                // A piece carrying the shift through (#158) moves as a whole.
                link.Geometry = Math.Abs(start - end) < 1e-9
                    ? Polyline.Offset(link.Geometry, start)
                    : Polyline.ShiftEnds(link.Geometry, start, end, taper);
                LayLanes(link);
                moved.Add(link.Id);
            }

            SeparateOverlappingBranches(layouts, moved);

            foreach (var c in _connectors.Where(c => moved.Contains(c.FromLink) || moved.Contains(c.ToLink)))
            {
                c.Geometry = ConnectorGeometry(_linkById[c.FromLink].Lanes[c.FromLane].Geometry, _linkById[c.ToLink].Lanes[c.ToLane].Geometry);
            }
        }

        /// <summary>
        /// Safety guard for forks and merges where OSM centrelines diverge too slowly or curve back toward the
        /// adjacent carriageway: pushes the secondary/ramp branch outward so its road surface and edge markings stay
        /// clear of the main road.
        /// </summary>
        private void SeparateOverlappingBranches(List<BranchLayout> layouts, HashSet<string> moved)
        {
            const double seamMargin = 0.20;

            static (Vec3 Closest, Vec3 Dir) ProjectOnto(Vec3 p, IReadOnlyList<Vec3> line)
            {
                var bestDistSq = double.PositiveInfinity;
                var bestClosest = line[0];
                var bestDir = (line[1] - line[0]).PlanarNormalized();
                for (var i = 1; i < line.Count; i++)
                {
                    var a = line[i - 1];
                    var b = line[i];
                    var ab = b - a;
                    var lenSq = (ab.X * ab.X) + (ab.Y * ab.Y);
                    var t = lenSq < 1e-12 ? 0.0 : Math.Clamp((((p.X - a.X) * ab.X) + ((p.Y - a.Y) * ab.Y)) / lenSq, 0.0, 1.0);
                    var proj = a + (ab * t);
                    var dx = p.X - proj.X;
                    var dy = p.Y - proj.Y;
                    var dSq = (dx * dx) + (dy * dy);
                    if (dSq < bestDistSq)
                    {
                        bestDistSq = dSq;
                        bestClosest = proj;
                        bestDir = lenSq < 1e-12 ? bestDir : ab.PlanarNormalized();
                    }
                }

                return (bestClosest, bestDir);
            }

            foreach (var (trunk, branches, atStart) in layouts)
            {
                for (var b = 0; b < branches.Count - 1; b++)
                {
                    var left = branches[b];
                    var right = branches[b + 1];
                    if (left.Layer != right.Layer || left.Geometry.Count < 2 || right.Geometry.Count < 2)
                    {
                        continue;
                    }

                    // Where a ramp shares a lane, ease the clearance in from the merge point
                    // instead of allowing an overlap along the entire branch.
                    var sharedLane = trunk.TotalWidth + 0.5 < left.TotalWidth + right.TotalWidth;

                    // Keep the higher-ranked (or wider) main carriageway fixed and push the ramp/secondary branch.
                    var rightIsMover = RoadClasses.Rank(left.RoadClass) > RoadClasses.Rank(right.RoadClass)
                        || (RoadClasses.Rank(left.RoadClass) == RoadClasses.Rank(right.RoadClass) && left.TotalWidth >= right.TotalWidth);
                    var reference = rightIsMover ? left : right;
                    var mover = rightIsMover ? right : left;
                    var sideSign = rightIsMover ? 1.0 : -1.0;
                    var minClearance = ((left.TotalWidth + right.TotalWidth) / 2.0) + seamMargin;

                    var pts = mover.Geometry.ToList();
                    var changed = false;
                    var farIndex = atStart ? pts.Count - 1 : 0;

                    double EnforceAt(int idx)
                    {
                        var (closest, dir) = ProjectOnto(pts[idx], reference.Geometry);
                        if (Math.Abs(pts[idx].Z - closest.Z) > 2.5)
                        {
                            return 0.0;
                        }

                        var outward = dir.RightNormal() * sideSign;
                        var signed = ((pts[idx].X - closest.X) * outward.X) + ((pts[idx].Y - closest.Y) * outward.Y);
                        var distance = (pts[idx] - (atStart ? pts[0] : pts[^1])).PlanarLength;
                        var t = sharedLane ? Math.Clamp(distance / 20, 0, 1) : 1;
                        var required = minClearance * t * t * (3 - (2 * t));
                        if (signed < required)
                        {
                            var push = required - signed;
                            pts[idx] += outward * push;
                            return push;
                        }

                        return 0.0;
                    }

                    for (var i = 1; i < pts.Count - 1; i++)
                    {
                        if (EnforceAt(i) > 1e-4)
                        {
                            changed = true;
                        }
                    }

                    // If the far endpoint of the ramp also clips into the main carriageway at a plain degree-2
                    // joint, push it outward and taper that exact 2D displacement smoothly along the continuation
                    // link so both pieces meet seamlessly at the exact same point.
                    var farJoint = _byNodeId[atStart ? mover.To : mover.From];
                    var farContinuation = farJoint.Node!.Control == NodeControl.None
                        && farJoint.Incoming.Count == 1
                        && farJoint.Outgoing.Count == 1
                        ? (atStart ? farJoint.Outgoing[0] : farJoint.Incoming[0])
                        : null;
                    if (farContinuation is { OppositeLinkId: null })
                    {
                        var beforeFar = pts[farIndex];
                        var farPush = EnforceAt(farIndex);
                        if (farPush > 1e-4)
                        {
                            changed = true;
                            var delta = new Vec3(pts[farIndex].X - beforeFar.X, pts[farIndex].Y - beforeFar.Y, 0);
                            var contPts = farContinuation.Geometry.ToList();
                            var contLen = Polyline.PlanarLength(contPts);
                            var contTaper = Math.Min(BranchTaperMetres, contLen);
                            var sAcc = 0.0;
                            for (var k = 0; k < contPts.Count; k++)
                            {
                                if (k > 0)
                                {
                                    sAcc += (contPts[k] - contPts[k - 1]).PlanarLength;
                                }

                                var distFromJoint = atStart ? sAcc : contLen - sAcc;
                                var t = contTaper <= 1e-6 ? 0.0 : Math.Clamp(1.0 - (distFromJoint / contTaper), 0.0, 1.0);
                                var ease = t * t * (3.0 - (2.0 * t));
                                if (ease > 0)
                                {
                                    contPts[k] += delta * ease;
                                }
                            }

                            farContinuation.Geometry = contPts;
                            LayLanes(farContinuation);
                            moved.Add(farContinuation.Id);
                        }
                    }

                    if (changed)
                    {
                        // Gentle Laplacian smoothing on interior points while re-enforcing the clearance bound.
                        for (var pass = 0; pass < 2; pass++)
                        {
                            for (var i = 1; i < pts.Count - 1; i++)
                            {
                                var avg = (pts[i - 1] + pts[i + 1]) * 0.5;
                                pts[i] = new Vec3((pts[i].X * 0.65) + (avg.X * 0.35), (pts[i].Y * 0.65) + (avg.Y * 0.35), pts[i].Z);
                                EnforceAt(i);
                            }
                        }

                        mover.Geometry = pts;
                        LayLanes(mover);
                        moved.Add(mover.Id);
                    }
                }
            }
        }

        /// <summary>Curve of a movement from the end of one lane to the start of another.</summary>
        private static IReadOnlyList<Vec3> ConnectorGeometry(IReadOnlyList<Vec3> a, IReadOnlyList<Vec3> b)
        {
            var start = a[^1];
            var end = b[0];
            var chord = end - start;
            var dist = chord.PlanarLength;
            if (dist < 0.5)
            {
                return new List<Vec3> { start, end };
            }

            var rawDirA = Polyline.Direction(a, atEnd: true, span: 3);
            var rawDirB = Polyline.Direction(b, atEnd: false, span: 3);
            var dirA = rawDirA.PlanarNormalized();
            var dirB = rawDirB.PlanarNormalized();
            // When nearly collinear lanes have zero or negative forward separation (e.g. a miter overlap or a
            // sideways step at an untrimmed joint), a cubic Bezier with forward handles reverses backwards into a
            // Z-loop. Connect directly instead.
            if ((dirA.X * dirB.X) + (dirA.Y * dirB.Y) > 0.5)
            {
                var avg = (dirA + dirB).PlanarNormalized();
                var forward = (chord.X * avg.X) + (chord.Y * avg.Y);
                if (forward <= 0.1 * dist)
                {
                    return new List<Vec3> { start, end };
                }
            }

            return Polyline.Bezier(start, rawDirA, end, rawDirB);
        }

        private sealed record BranchLayout(Link Trunk, List<Link> Branches, bool AtStart);

        /// <summary>Length over which a fork or merge branch eases from the flush edge to its own centreline.</summary>
        private const double BranchTaperMetres = 60;

        /// <summary>
        /// Sideways shifts (positive = right) of link ends at forks and merges of one-way roads (#146). OSM draws
        /// roads as centrelines meeting in one node, so an exit ramp started in the middle of the carriageway and
        /// the lanes going on jumped sideways. The leftmost branch keeps its left edge flush with the road it leaves
        /// or joins, the rightmost branch its right edge.
        /// </summary>
        private Dictionary<(Link Link, bool AtStart), double> BranchShifts(List<BranchLayout> layouts)
        {
            var shifts = new Dictionary<(Link, bool), double>();
            foreach (var g in _nodes.Values)
            {
                if (g.Node!.Control is NodeControl.Roundabout or NodeControl.Boundary || g.Incoming.Concat(g.Outgoing).Any(l => l.OppositeLinkId is not null))
                {
                    continue;
                }

                if (g.Incoming.Count == 1 && g.Outgoing.Count >= 2)
                {
                    var trunk = g.Incoming[0];
                    var dir = Polyline.Direction(trunk.Geometry, atEnd: true);
                    // Branches left to right: the more a branch turns right, the further right it lies.
                    var branches = g.Outgoing.OrderByDescending(o => Polyline.SignedAngle(dir, Polyline.Direction(o.Geometry, atEnd: false))).ToList();
                    layouts.Add(new BranchLayout(trunk, branches, true));
                    shifts[(branches[0], true)] = -(trunk.TotalWidth - branches[0].TotalWidth) / 2;
                    shifts[(branches[^1], true)] = (trunk.TotalWidth - branches[^1].TotalWidth) / 2;
                }
                else if (g.Outgoing.Count == 1 && g.Incoming.Count >= 2)
                {
                    var trunk = g.Outgoing[0];
                    var dir = Polyline.Direction(trunk.Geometry, atEnd: false);
                    // A road joining from the right turns right into the trunk (left to right: decreasing turn).
                    var branches = g.Incoming.OrderByDescending(i => Polyline.SignedAngle(Polyline.Direction(i.Geometry, atEnd: true), dir)).ToList();
                    layouts.Add(new BranchLayout(trunk, branches, false));
                    shifts[(branches[0], false)] = -(trunk.TotalWidth - branches[0].TotalWidth) / 2;
                    shifts[(branches[^1], false)] = (trunk.TotalWidth - branches[^1].TotalWidth) / 2;
                }
                else if (g.Node.Control == NodeControl.None
                    && g.Incoming.Count == 1
                    && g.Outgoing.Count == 1
                    && Math.Abs(g.Incoming[0].TotalWidth - g.Outgoing[0].TotalWidth) > 0.01)
                {
                    var incoming = g.Incoming[0];
                    var outgoing = g.Outgoing[0];
                    var angle = Polyline.SignedAngle(
                        Polyline.Direction(incoming.Geometry, atEnd: true),
                        Polyline.Direction(outgoing.Geometry, atEnd: false));
                    if (Math.Abs(angle) < 25)
                    {
                        static double LaneOffset(Link link, int laneIndex)
                        {
                            var leftOf = 0.0;
                            for (var k = link.Lanes.Count - 1; k > laneIndex; k--)
                            {
                                leftOf += link.Lanes[k].Width;
                            }

                            return (-link.TotalWidth / 2) + leftOf + (link.Lanes[laneIndex].Width / 2);
                        }

                        var nodeConns = _connectors
                            .Where(c => c.NodeId == g.Node.Id && c.FromLink == incoming.Id && c.ToLink == outgoing.Id)
                            .ToList();
                        if (nodeConns.Count > 0)
                        {
                            var narrowing = incoming.TotalWidth > outgoing.TotalWidth;
                            var delta = Math.Abs(incoming.TotalWidth - outgoing.TotalWidth) / 2;
                            double Cost(double shift) => nodeConns.Sum(c =>
                            {
                                var inOff = LaneOffset(incoming, c.FromLane) + (narrowing ? 0 : shift);
                                var outOff = LaneOffset(outgoing, c.ToLane) + (narrowing ? shift : 0);
                                var diff = outOff - inOff;
                                return diff * diff;
                            });
                            var chosen = Cost(-delta) <= Cost(delta) ? -delta : delta;
                            shifts[(narrowing ? outgoing : incoming, narrowing)] = chosen;
                        }
                    }
                }
            }

            // A branch too short to ease its shift in carries it whole, and the piece before it (merge) or
            // after it (fork) eases it in instead (#158: a 2.2 m last ramp piece jumped sideways).
            foreach (var ((link, atStart), shift) in shifts.ToList())
            {
                var current = link;
                for (var hop = 0; hop < 4 && current.Length < ShortBranchMetres; hop++)
                {
                    // The far end is a branch of its own fork or merge: leave its shift alone.
                    if (shifts.TryGetValue((current, !atStart), out var own) && Math.Abs(own - shift) > 1e-9)
                    {
                        break;
                    }

                    shifts[(current, !atStart)] = shift;
                    var joint = _byNodeId[atStart ? current.To : current.From];
                    var neighbours = atStart ? joint.Outgoing : joint.Incoming;
                    var others = atStart ? joint.Incoming : joint.Outgoing;
                    if (neighbours.Count != 1 || others.Count != 1 || neighbours[0].OppositeLinkId is not null || shifts.ContainsKey((neighbours[0], atStart)))
                    {
                        break;
                    }

                    current = neighbours[0];
                    shifts[(current, atStart)] = shift;
                }
            }

            return shifts;
        }

        /// <summary>Branches shorter than this carry their shift whole onto the piece before or after.</summary>
        private const double ShortBranchMetres = 20;

        /// <summary>
        /// Rings of small roundabouts (centre line under <see cref="CompilerOptions.TightRoundaboutMetres"/>,
        /// about 22 m across) are too tight for articulated trucks (RVS 03.05.14: at least ~26 m outer
        /// diameter): they get an assumed length limit unless the way has one (#125). Runs on the
        /// untrimmed geometry.
        /// </summary>
        private void LimitTightRoundabouts()
        {
            var ring = _links.Where(l => l.Roundabout).ToList();
            var parent = ring.SelectMany(l => new[] { l.From, l.To }).Distinct().ToDictionary(n => n, n => n);
            string Find(string n) => parent[n] == n ? n : parent[n] = Find(parent[n]);
            foreach (var l in ring)
            {
                parent[Find(l.From)] = Find(l.To);
            }

            foreach (var group in ring.GroupBy(l => Find(l.From)))
            {
                // A two-way ring piece counts once.
                var circumference = group
                    .Where(l => l.OppositeLinkId is null || string.CompareOrdinal(l.Id, l.OppositeLinkId) < 0)
                    .Sum(l => Polyline.PlanarLength(l.Geometry));
                if (circumference >= options.TightRoundaboutMetres)
                {
                    continue;
                }

                foreach (var l in group.Where(l => l.Limits?.MaxLength is null))
                {
                    l.Limits = (l.Limits ?? new VehicleLimits()) with { MaxLength = options.TightRoundaboutMaxLength };
                    l.Assumed.Add("maxLength");
                }
            }
        }

        /// <summary>
        /// How far each road end is cut back at a junction (#123): at least the node's radius, and for
        /// every other road leaving at an acute angle, far enough that this road starts outside the
        /// other's footprint and beyond its corner. Otherwise a road branching off at 45° starts inside
        /// a wide approach, and turning into it means going back.
        /// </summary>
        private Dictionary<(Link Link, bool AtStart), double> EndTrims()
        {
            const double minAngle = 15 * Math.PI / 180; // nearly parallel: the same arm (carriageways)
            const double maxTrim = 25;
            const double margin = 0.5;
            var trims = new Dictionary<(Link, bool), double>();
            foreach (var g in _nodes.Values.Where(n => n.TrimRadius > 0))
            {
                // Directions pointing away from the node, with the road's width left and right of them.
                var ends = g.Outgoing.Select(l => (Link: l, AtStart: true, Dir: Polyline.Direction(l.Geometry, atEnd: false).PlanarNormalized()))
                    .Concat(g.Incoming.Select(l => (Link: l, AtStart: false, Dir: (Polyline.Direction(l.Geometry, atEnd: true) * -1).PlanarNormalized())))
                    .Select(e => (e.Link, e.AtStart, e.Dir, Extent: ArmExtent(e.Link, e.AtStart)))
                    .ToList();
                var pairs = new List<(int Self, int Other, double Cos, double Sin, double OtherWidth, double SelfWidth)>();
                for (var i = 0; i < ends.Count; i++)
                {
                    for (var j = 0; j < ends.Count; j++)
                    {
                        var (a, b) = (ends[i], ends[j]);
                        if (i == j || b.Link.Id == a.Link.OppositeLinkId)
                        {
                            continue;
                        }

                        var cos = Math.Clamp((a.Dir.X * b.Dir.X) + (a.Dir.Y * b.Dir.Y), -1, 1);
                        var angle = Math.Acos(cos);
                        if (angle is < minAngle or >= Math.PI / 2)
                        {
                            continue;
                        }

                        // Is `a` to the left of `b`? Then b's left side faces a, and a's right side faces b.
                        var aLeftOfB = (b.Dir.X * a.Dir.Y) - (b.Dir.Y * a.Dir.X) > 0;
                        pairs.Add((i, j, cos, Math.Sin(angle), aLeftOfB ? b.Extent.Left : b.Extent.Right, aLeftOfB ? a.Extent.Right : a.Extent.Left));
                    }
                }

                // Pass 1: this road's near edge leaves the other road's strip.
                var trim = ends.Select(_ => g.TrimRadius).ToArray();
                foreach (var (self, _, cos, sin, otherWidth, selfWidth) in pairs)
                {
                    trim[self] = Math.Max(trim[self], (otherWidth + margin + (selfWidth * cos)) / sin);
                }

                // Pass 2: ... and starts beyond the other road's corner (its cut-back end at its near edge).
                var first = trim.ToArray();
                foreach (var (self, other, cos, sin, otherWidth, _) in pairs)
                {
                    trim[self] = Math.Max(trim[self], (first[other] * cos) + (otherWidth * sin) + margin);
                }

                for (var i = 0; i < ends.Count; i++)
                {
                    trims[(ends[i].Link, ends[i].AtStart)] = Math.Min(trim[i], maxTrim);
                }
            }

            // A plain change of width has no intersection radius. Reserve distance on the
            // narrow arm for continuing, merging and newly available lanes to fan out.
            foreach (var g in _nodes.Values.Where(g => g.Node!.Control == NodeControl.None && g.Pieces.Count == 2))
            {
                foreach (var a in g.Incoming)
                {
                    var b = g.Outgoing.FirstOrDefault(l => l.Id != a.OppositeLinkId);
                    if (b is null || b == a || (a.OppositeLinkId is null) != (b.OppositeLinkId is null))
                    {
                        continue;
                    }

                    ReserveTaper(a, b);
                }
            }

            void ReserveTaper(Link a, Link b)
            {
                var widthChange = b.TotalWidth - a.TotalWidth;
                if (a.Structure != Structure.None
                    || b.Structure != Structure.None || Math.Abs(widthChange) < 1
                    || Math.Abs(Polyline.SignedAngle(Polyline.Direction(a.Geometry, true), Polyline.Direction(b.Geometry, false))) >= 25)
                {
                    return;
                }

                var narrow = widthChange > 0 ? a : b;
                narrow.Assumed.Add(widthChange > 0 ? "taperEnd" : "taperStart");
                var distance = Math.Min(20, Math.Max(10, Math.Abs(widthChange) * 2));
                trims[(narrow, widthChange < 0)] = Math.Min(distance, Polyline.PlanarLength(narrow.Geometry) / 3);
            }

            return trims;
        }

        /// <summary>
        /// Width of a road arm left and right of the direction pointing away from the node: its lanes
        /// lie right of the travel direction, from the gap to the centre line (or centred when one-way).
        /// </summary>
        private (double Left, double Right) ArmExtent(Link link, bool outgoing)
        {
            double LeftEdge(Link l) => _bothWaysGap[l] >= 0 ? _bothWaysGap[l] : -l.TotalWidth / 2;
            var travelRight = LeftEdge(link) + link.TotalWidth;
            var travelLeft = link.OppositeLinkId is { } o && _linkById[o] is var opposite
                ? LeftEdge(opposite) + opposite.TotalWidth
                : -LeftEdge(link);
            return outgoing ? (travelLeft, travelRight) : (travelRight, travelLeft);
        }

        private double RoadHalfWidth(Link link)
        {
            var opposite = link.OppositeLinkId is { } o ? _linkById[o] : null;
            var gap = Math.Max(0, _bothWaysGap[link]) * 2;
            return opposite is null ? link.TotalWidth / 2 : (link.TotalWidth + opposite.TotalWidth + gap) / 2;
        }

        // ---------------------------------------------------------------- connectors

        private void BuildConnectors()
        {
            foreach (var g in _nodes.Values.OrderBy(n => n.Node!.Id.Length).ThenBy(n => n.Node!.Id, StringComparer.Ordinal))
            {
                var node = g.Node!;
                if (node.Control == NodeControl.Boundary)
                {
                    continue;
                }

                var majorPieces = node.Control == NodeControl.Priority ? MajorPieces(g) : [];
                var merge = MergeLanes(g);
                var customOutgoing = new HashSet<string>(StringComparer.Ordinal);
                foreach (var incoming in g.Incoming)
                {
                    var candidates = g.Outgoing.Where(o => o.Id != incoming.OppositeLinkId).ToList();
                    if (candidates.Count == 0)
                    {
                        candidates = g.Outgoing.ToList(); // dead end: allow turning around
                    }

                    var allowedIn = incoming.Lanes.Aggregate(VehicleClasses.None, (a, l) => a | l.Allowed);
                    var movements = candidates
                        .Where(o => (o.Lanes.Aggregate(VehicleClasses.None, (a, l) => a | l.Allowed) & allowedIn) != VehicleClasses.None)
                        .Select(o => (Out: o, Angle: Polyline.SignedAngle(Polyline.Direction(incoming.Geometry, atEnd: true), Polyline.Direction(o.Geometry, atEnd: false))))
                        .OrderByDescending(m => m.Angle)
                        .ToList();
                    // #123: no turning back where the road goes on (e.g. a two-way road splitting into
                    // carriageways), unless an arrow allows it.
                    if (movements.Any(m => TurnLanesParser.Classify(m.Angle) != Turn.Reverse)
                        && !incoming.Lanes.Any(l => (l.Turns & TurnMarkings.Reverse) != 0))
                    {
                        movements = movements.Where(m => TurnLanesParser.Classify(m.Angle) != Turn.Reverse).ToList();
                    }

                    var forks = ForkMarkings(movements.Select(m => TurnLanesParser.Classify(m.Angle)).ToList());
                    var forkLanes = ForkLanes(incoming, movements.Select(m => TurnLanesParser.Classify(m.Angle)).ToList());
                    var planned = new List<(Link Out, Turn Turn, List<(int From, int To)> Pairs)>();
                    var custom = false;
                    for (var i = 0; i < movements.Count; i++)
                    {
                        var outgoing = movements[i].Out;
                        var turn = TurnLanesParser.Classify(movements[i].Angle);
                        var key = g.OsmId is { } osm && _neighbours[incoming].End is { } from && _neighbours[outgoing].Start is { } to
                            ? new MovementKey(osm, from, to)
                            : (MovementKey?)null;
                        if (key is { } banned && overrides.BannedMovements.Contains(banned))
                        {
                            custom = true;
                            customOutgoing.Add(outgoing.Id);
                            continue;
                        }

                        IEnumerable<(int From, int To)> pairs;
                        if (key is { } k && overrides.LaneConnections.TryGetValue(k, out var map))
                        {
                            custom = true;
                            customOutgoing.Add(outgoing.Id);
                            pairs = map.Where(kv => kv.Key < incoming.Lanes.Count)
                                .SelectMany(kv => kv.Value.Where(t => t < outgoing.Lanes.Count).Select(t => (kv.Key, t)));
                        }
                        else
                        {
                            pairs = CoverClasses(incoming, outgoing, (merge?.GetValueOrDefault(incoming) ?? MapLanes(incoming, outgoing, turn, forks[i], movements.Count, forkLanes?[i])).ToList());
                        }

                        planned.Add((outgoing, turn, pairs.ToList()));
                    }

                    if (!custom)
                    {
                        ConnectDeadLanes(incoming, planned);
                        CoverLaneClasses(incoming, planned);
                    }

                    foreach (var (outgoing, turn, pairs) in planned)
                    {
                        foreach (var (fromLane, toLane) in pairs)
                        {
                            AddConnector(g, incoming, fromLane, outgoing, toLane, turn, majorPieces);
                        }
                    }
                }

                ConnectOrphanOutgoingLanes(g, customOutgoing, majorPieces);
            }
        }

        /// <summary>
        /// Ensures every lane of an outgoing link that receives traffic at <paramref name="g"/> has at least
        /// one incoming connector: when a single turning or forking lane feeds a multi-lane ramp or road
        /// (e.g. 1 right-turn lane entering a 2-lane right-turn ramp), the nearest compatible incoming
        /// connector fans out to feed the remaining outgoing lane(s) so no lane starts orphaned.
        /// </summary>
        private void ConnectOrphanOutgoingLanes(GraphNode g, HashSet<string> customOutgoing, HashSet<Piece> majorPieces)
        {
            var nodeId = g.Node!.Id;
            foreach (var outgoing in g.Outgoing)
            {
                if (outgoing.Lanes.Count <= 1 || customOutgoing.Contains(outgoing.Id))
                {
                    continue;
                }

                var existing = _connectors.Where(c => c.NodeId == nodeId && c.ToLink == outgoing.Id).ToList();
                if (existing.Count == 0)
                {
                    continue;
                }

                var fed = existing.Select(c => c.ToLane).ToHashSet();
                for (var toLane = 0; toLane < outgoing.Lanes.Count; toLane++)
                {
                    if (fed.Contains(toLane))
                    {
                        continue;
                    }

                    var targetAllowed = outgoing.Lanes[toLane].Allowed;
                    var lane = toLane;
                    var donor = existing
                        .Where(c => (_linkById[c.FromLink].Lanes[c.FromLane].Allowed & targetAllowed) != VehicleClasses.None)
                        .OrderBy(c => Math.Abs(c.ToLane - lane))
                        .ThenBy(c => c.Turn == Turn.Through ? 0 : 1)
                        .ThenBy(c => c.FromLane)
                        .FirstOrDefault();
                    if (donor is null)
                    {
                        continue;
                    }

                    AddConnector(g, _linkById[donor.FromLink], donor.FromLane, outgoing, toLane, donor.Turn, majorPieces);
                    fed.Add(toLane);
                }
            }
        }

        /// <summary>
        /// Source lanes per movement where a marked road forks into branches that all run nearly straight
        /// (motorway exits, #134), or null: lanes ordered by the direction of their arrow (left … through or
        /// unmarked … right) go to the branches in their order left to right, one arrow direction per branch
        /// when the counts match; with two branches, the right one takes the lanes with right arrows. Lanes
        /// with a through arrow as well also go with the through lanes.
        /// </summary>
        private static List<IReadOnlyList<int>>? ForkLanes(Link incoming, List<Turn> turns)
        {
            if (turns.Count < 2 || turns.Any(t => t != Turn.Through) || incoming.Lanes.All(l => l.Turns == TurnMarkings.None))
            {
                return null;
            }

            static int Score(TurnMarkings t) =>
                (t & (TurnMarkings.SharpRight | TurnMarkings.Right)) != 0 ? 2
                : (t & TurnMarkings.SlightRight) != 0 && (t & TurnMarkings.Through) == 0 ? 1
                : (t & (TurnMarkings.SharpLeft | TurnMarkings.Left)) != 0 ? -2
                : (t & TurnMarkings.SlightLeft) != 0 && (t & TurnMarkings.Through) == 0 ? -1
                : 0;

            var score = incoming.Lanes.Select(l => Score(l.Turns)).ToList();
            var distinct = score.Distinct().Order().ToList();
            // Movements are ordered left to right; their source lanes, by score group.
            var groups = new List<IReadOnlyList<int>>();
            if (distinct.Count == turns.Count)
            {
                groups.AddRange(distinct.Select(d => (IReadOnlyList<int>)Enumerable.Range(0, score.Count).Where(k => score[k] == d).ToList()));
            }
            else if (turns.Count == 2 && score.Any(s => s > 0) && score.Any(s => s <= 0))
            {
                groups.Add(Enumerable.Range(0, score.Count).Where(k => score[k] <= 0).ToList());
                groups.Add(Enumerable.Range(0, score.Count).Where(k => score[k] > 0).ToList());
            }
            else
            {
                return null;
            }

            // A lane with a through arrow besides its turn arrow (through;right) also feeds the branch of the
            // through lanes (#166: Centralbron in Stockholm).
            var straight = groups.FindIndex(g => g.Any(k => score[k] == 0));
            if (straight >= 0)
            {
                var shared = Enumerable.Range(0, score.Count)
                    .Where(k => score[k] != 0 && (incoming.Lanes[k].Turns & TurnMarkings.Through) != 0 && !groups[straight].Contains(k));
                groups[straight] = groups[straight].Concat(shared).Order().ToList();
            }

            return groups;
        }

        /// <summary>
        /// Lane permissions along a movement (#133): a source lane whose vehicle classes cannot use any of its
        /// target lanes (one became a bus lane) also gets the nearest target lane that allows them, so its
        /// cars do not end up on a lane without a way on.
        /// </summary>
        private static List<(int From, int To)> CoverClasses(Link incoming, Link outgoing, List<(int From, int To)> pairs)
        {
            foreach (var from in pairs.Select(p => p.From).Distinct().ToList())
            {
                var targets = pairs.Where(p => p.From == from).Select(p => p.To).ToList();
                var covered = targets.Aggregate(VehicleClasses.None, (a, t) => a | outgoing.Lanes[t].Allowed);
                var missing = incoming.Lanes[from].Allowed & ~covered;
                if (missing == VehicleClasses.None)
                {
                    continue;
                }

                var near = targets.Average();
                var extra = outgoing.Lanes
                    .Where(l => (l.Allowed & missing) != VehicleClasses.None && !targets.Contains(l.Index))
                    .OrderBy(l => Math.Abs(l.Index - near))
                    .ThenBy(l => l.Index)
                    .Select(l => (int?)l.Index)
                    .FirstOrDefault();
                if (extra is { } t)
                {
                    pairs.Add((from, t));
                }
            }

            return pairs;
        }

        /// <summary>
        /// The turn arrows to match per movement (ordered left to right). Where a road forks into several
        /// movements within the "through" angle, the leftmost branch takes slight-left arrows and the
        /// rightmost slight-right ones (#118: B3 exits in Krems).
        /// </summary>
        private static List<Turn> ForkMarkings(List<Turn> turns)
        {
            var result = turns.ToList();
            var through = Enumerable.Range(0, turns.Count).Where(i => turns[i] == Turn.Through).ToList();
            if (through.Count >= 2)
            {
                result[through[0]] = Turn.SlightLeft;
                result[through[^1]] = Turn.SlightRight;
            }

            return result;
        }

        /// <summary>
        /// Every lane must lead somewhere for each vehicle class it carries (#150: a lane given only to a bus-only
        /// link stranded its cars): a lane whose classes have no way on copies the movement of the nearest lane that
        /// has one for them, onto the adjacent target lane.
        /// </summary>
        private static void CoverLaneClasses(Link incoming, List<(Link Out, Turn Turn, List<(int From, int To)> Pairs)> planned)
        {
            for (var lane = 0; lane < incoming.Lanes.Count; lane++)
            {
                var covered = planned
                    .SelectMany(p => p.Pairs.Where(x => x.From == lane).Select(x => p.Out.Lanes[x.To].Allowed))
                    .Aggregate(VehicleClasses.None, (a, c) => a | c);
                var missing = incoming.Lanes[lane].Allowed & ~covered;
                if (missing == VehicleClasses.None)
                {
                    continue;
                }

                var from = lane;
                var donor = planned
                    .SelectMany(p => p.Pairs.Where(x => x.From != from && (p.Out.Lanes[x.To].Allowed & missing) != VehicleClasses.None).Select(x => (p.Out, p.Pairs, x.From, x.To)))
                    .OrderBy(t => Math.Abs(t.From - from))
                    .ThenBy(t => t.From)
                    .Select(t => ((Link Out, List<(int From, int To)> Pairs, int From, int To)?)t)
                    .FirstOrDefault();
                if (donor is not { } d)
                {
                    continue;
                }

                var to = Math.Clamp(d.To + lane - d.From, 0, d.Out.Lanes.Count - 1);
                if ((d.Out.Lanes[to].Allowed & missing) == VehicleClasses.None)
                {
                    to = d.To;
                }

                if (!d.Pairs.Contains((lane, to)))
                {
                    d.Pairs.Add((lane, to));
                }
            }
        }

        /// <summary>
        /// Every lane must lead somewhere (#118): a lane the arrows left without a movement continues like its
        /// nearest neighbour lane (the rightmost of the neighbour's movements for a lane to its right, the
        /// leftmost for one to its left) onto the adjacent target lane.
        /// </summary>
        private static void ConnectDeadLanes(Link incoming, List<(Link Out, Turn Turn, List<(int From, int To)> Pairs)> planned)
        {
            var served = planned.SelectMany(p => p.Pairs.Select(x => x.From)).ToHashSet();
            if (served.Count == 0)
            {
                return;
            }

            foreach (var lane in Enumerable.Range(0, incoming.Lanes.Count).Where(l => !served.Contains(l)))
            {
                var neighbour = served.OrderBy(s => Math.Abs(s - lane)).ThenBy(s => s).First();
                var right = lane < neighbour;
                var options = planned.Where(p => p.Pairs.Any(x => x.From == neighbour)).ToList();
                var (outgoing, _, pairs) = right ? options[^1] : options[0];
                var targets = pairs.Where(x => x.From == neighbour).Select(x => x.To).ToList();
                var to = Math.Clamp((right ? targets.Min() : targets.Max()) + lane - neighbour, 0, outgoing.Lanes.Count - 1);
                pairs.Add((lane, to));
            }
        }

        private IEnumerable<(int From, int To)> MapLanes(Link incoming, Link outgoing, Turn turn, Turn marking, int movementCount, IReadOnlyList<int>? forkSources = null)
        {
            var n = incoming.Lanes.Count;
            var m = outgoing.Lanes.Count;
            IReadOnlyList<int> sources = forkSources ?? [];

            // With a single way on, the arrows belong to a junction further ahead (the way is split before
            // it): every lane continues (#118).
            if (sources.Count == 0 && movementCount > 1 && incoming.Lanes.Any(l => l.Turns != TurnMarkings.None))
            {
                foreach (var compatible in TurnLanesParser.Compatible(marking))
                {
                    sources = incoming.Lanes.Where(l => (l.Turns & compatible) != 0).Select(l => l.Index).ToList();
                    if (sources.Count > 0)
                    {
                        break;
                    }
                }

                // Unmarked lanes between or next to the lanes of a straight movement belong to it (#134: A23,
                // through|none|none|through|slight_right; the two unmarked lanes were attached afterwards and
                // crossed the others), up to the next lane marked for something else.
                if (sources.Count > 0 && turn == Turn.Through && sources.Any(k => (incoming.Lanes[k].Turns & TurnMarkings.Through) != 0))
                {
                    var set = sources.ToHashSet();
                    for (var u = sources.Min(); u <= sources.Max(); u++)
                    {
                        if (incoming.Lanes[u].Turns == TurnMarkings.None)
                        {
                            set.Add(u);
                        }
                    }

                    for (var u = sources.Min() - 1; u >= 0 && incoming.Lanes[u].Turns == TurnMarkings.None; u--)
                    {
                        set.Add(u);
                    }

                    for (var u = sources.Max() + 1; u < n && incoming.Lanes[u].Turns == TurnMarkings.None; u++)
                    {
                        set.Add(u);
                    }

                    sources = set.Order().ToList();
                }

                // No arrow fits: lanes without arrows take the movement, as on unmarked roads below.
                var unmarked = incoming.Lanes.Where(l => l.Turns == TurnMarkings.None).Select(l => l.Index).ToList();
                if (sources.Count == 0 && unmarked.Count > 0)
                {
                    sources = turn == Turn.Through || unmarked.Count == 1 ? unmarked
                        : TurnLanesParser.IsRightish(turn) ? [unmarked[0]]
                        : TurnLanesParser.IsLeftish(turn) ? [unmarked[^1]]
                        : unmarked;
                }
            }

            if (sources.Count == 0)
            {
                sources = movementCount <= 1 || turn == Turn.Through || n == 1
                    ? Enumerable.Range(0, n).ToList()
                    : TurnLanesParser.IsRightish(turn) ? [0] : TurnLanesParser.IsLeftish(turn) ? [n - 1] : Enumerable.Range(0, n).ToList();
            }

            var k = sources.Count;
            var straight = !TurnLanesParser.IsLeftish(turn) && !TurnLanesParser.IsRightish(turn);
            var added = straight && k == n && m > n ? AddedOnTheRight(incoming, outgoing) : 0;
            for (var j = 0; j < k; j++)
            {
                if (TurnLanesParser.IsLeftish(turn) && movementCount > 1)
                {
                    // align from the left
                    var fromLeft = k - 1 - j;
                    yield return (sources[j], Math.Max(0, m - 1 - Math.Min(fromLeft, m - 1)));
                }
                else
                {
                    yield return (sources[j], Math.Min(j + added, m - 1));
                }
            }

            // Added lanes are fed by the nearest source lane (through movements): on the right where the
            // arrows show them there, else on the left.
            if (straight && m > k)
            {
                for (var t = 0; t < added; t++)
                {
                    yield return (sources[0], t);
                }

                for (var t = k + added; t < m; t++)
                {
                    yield return (sources[k - 1], t);
                }
            }
        }

        /// <summary>
        /// Lanes a road that widens adds on the right (#165): the shift that lines up most of the arrows of
        /// the lanes before with those after (left|left|through|through → left|left|through|through|right:
        /// one). Without arrows, or with no better fit, lanes are added on the left (none).
        /// </summary>
        private static int AddedOnTheRight(Link incoming, Link outgoing)
        {
            var (n, m) = (incoming.Lanes.Count, outgoing.Lanes.Count);
            var (best, bestScore) = (0, 0);
            for (var shift = 0; shift <= m - n; shift++)
            {
                var score = 0;
                for (var j = 0; j < n; j++)
                {
                    var (a, b) = (incoming.Lanes[j].Turns, outgoing.Lanes[j + shift].Turns);
                    if (a != TurnMarkings.None && b != TurnMarkings.None)
                    {
                        score += (a & b) != 0 ? 1 : -1;
                    }
                }

                if (score > bestScore)
                {
                    (best, bestScore) = (shift, score);
                }
            }

            return best;
        }

        private void AddConnector(GraphNode g, Link incoming, int fromLane, Link outgoing, int toLane, Turn turn, HashSet<Piece> majorPieces)
        {
            var geometry = ConnectorGeometry(incoming.Lanes[fromLane].Geometry, outgoing.Lanes[toLane].Geometry);
            var priority = g.Node!.Control switch
            {
                NodeControl.Signal => ConnectorPriority.Signal,
                NodeControl.Roundabout => incoming.Roundabout ? ConnectorPriority.RoundaboutRing : ConnectorPriority.RoundaboutEntry,
                NodeControl.RightBeforeLeft => ConnectorPriority.RightBeforeLeft,
                NodeControl.AllWayStop or NodeControl.LevelCrossing => ConnectorPriority.Stop,
                NodeControl.Priority => _approachSigns.GetValueOrDefault(incoming) == Sign.Stop
                    || (_approachSigns.GetValueOrDefault(incoming) == Sign.None && !majorPieces.Contains(_pieceOf[incoming])
                        && (SignRule.NodeSigns(g.Tags) & SignKinds.Stop) != 0) // a sign on the junction node itself
                    ? ConnectorPriority.Stop
                    : majorPieces.Contains(_pieceOf[incoming]) && !TurnLanesParser.IsLeftish(turn)
                        ? ConnectorPriority.Major
                        : ConnectorPriority.Minor,
                _ => ConnectorPriority.Major,
            };
            _connectors.Add(new Connector
            {
                Id = $"c{_connectors.Count.ToString(System.Globalization.CultureInfo.InvariantCulture)}",
                NodeId = g.Node.Id,
                FromLink = incoming.Id,
                FromLane = fromLane,
                ToLink = outgoing.Id,
                ToLane = toLane,
                Turn = turn,
                Priority = priority,
                Geometry = geometry,
            });
        }

        /// <summary>
        /// Lane mapping where several roads merge into one (motorway on-ramps, #81): the main road keeps the
        /// lanes counted from the left, roads joining from the right map onto the rightmost lanes.
        /// Returns null when the node is not a pure merge.
        /// </summary>
        private Dictionary<Link, IEnumerable<(int From, int To)>>? MergeLanes(GraphNode g)
        {
            if (g.Incoming.Count < 2 || g.Node!.Control is NodeControl.Signal or NodeControl.Roundabout)
            {
                return null;
            }

            var targets = g.Incoming.Select(i => g.Outgoing.Where(o => o.Id != i.OppositeLinkId).ToList()).ToList();
            if (targets.Any(t => t.Count != 1) || targets.Select(t => t[0]).Distinct().Count() != 1)
            {
                return null;
            }

            var outgoing = targets[0][0];
            var outDir = Polyline.Direction(outgoing.Geometry, atEnd: false);
            var main = g.Incoming
                .OrderByDescending(l => RoadClasses.Rank(l.RoadClass))
                .ThenBy(l => Math.Abs(Polyline.SignedAngle(Polyline.Direction(l.Geometry, atEnd: true), outDir)))
                .First();
            var mainAngle = Polyline.SignedAngle(Polyline.Direction(main.Geometry, atEnd: true), outDir);
            var m = outgoing.Lanes.Count;
            var result = new Dictionary<Link, IEnumerable<(int From, int To)>>();
            foreach (var incoming in g.Incoming)
            {
                var n = incoming.Lanes.Count;
                var angle = Polyline.SignedAngle(Polyline.Direction(incoming.Geometry, atEnd: true), outDir);
                // A road that must turn right (clockwise) to join comes from the right-hand side.
                var fromRight = incoming != main && angle < mainAngle;
                result[incoming] = Enumerable.Range(0, n)
                    .Select(i => fromRight || (incoming != main && n >= m) ? (i, Math.Min(i, m - 1)) : (i, Math.Max(0, m - n + i)))
                    .ToList();
            }

            return result;
        }

        /// <summary>The (up to two) pieces forming the priority road through a junction.</summary>
        private HashSet<Piece> MajorPieces(GraphNode g)
        {
            var unsigned = g.Pieces
                .Where(p => !g.Incoming.Any(l => _pieceOf[l] == p && _approachSigns.GetValueOrDefault(l) != Sign.None))
                .ToList();
            if (unsigned.Count == 0)
            {
                return [];
            }

            static int Rank(Piece p) => SignRule.Rank(p.RoadClass, SignRule.IsPriorityRoad(p.Way.Tags));
            var first = unsigned.OrderByDescending(Rank).ThenBy(p => p.Index).First();
            var firstDir = OutwardDirection(g, first);
            var second = unsigned.Where(p => p != first)
                .OrderByDescending(Rank)
                .ThenByDescending(p => Math.Abs(Polyline.SignedAngle(firstDir, OutwardDirection(g, p))))
                .FirstOrDefault();
            var explicitMinor = (SignRule.NodeSigns(g.Tags) & (SignKinds.Stop | SignKinds.GiveWay)) != 0;
            if (explicitMinor && second is not null && Rank(second) < Rank(first))
            {
                second = null;
            }

            return second is null ? [first] : [first, second];
        }

        private static Vec3 OutwardDirection(GraphNode g, Piece p)
        {
            var points = p.StartKey == g.Key ? p.Points : Polyline.Reverse(p.Points);
            return Polyline.Direction(points, atEnd: false);
        }

        /// <summary>The sign governing each link's approach to its end node, for rendering and inspection (#104).</summary>
        private void AssignEndSigns()
        {
            var byLink = _connectors.ToLookup(c => c.FromLink, StringComparer.Ordinal);
            foreach (var link in _links)
            {
                var end = _byNodeId[link.To];
                var connectors = byLink[link.Id].ToList();
                link.EndSign = end.Node!.Control switch
                {
                    NodeControl.AllWayStop or NodeControl.LevelCrossing => EndSign.Stop,
                    NodeControl.Roundabout when !link.Roundabout => EndSign.GiveWay,
                    NodeControl.Priority when _approachSigns.GetValueOrDefault(link) == Sign.Stop || connectors.Any(c => c.Priority == ConnectorPriority.Stop) => EndSign.Stop,
                    NodeControl.Priority when _approachSigns.GetValueOrDefault(link) == Sign.GiveWay => EndSign.GiveWay,
                    NodeControl.Priority when connectors.Count > 0 && connectors.All(c => c.Priority == ConnectorPriority.Minor) => EndSign.GiveWay,
                    NodeControl.Priority when SignRule.IsPriorityRoad(_pieceOf[link].Way.Tags) => EndSign.PriorityRoad,
                    _ => EndSign.None,
                };
            }
        }

        private void BuildConflicts()
        {
            foreach (var group in _connectors.GroupBy(c => c.NodeId))
            {
                var list = group.ToList();
                for (var i = 0; i < list.Count; i++)
                {
                    for (var j = i + 1; j < list.Count; j++)
                    {
                        var a = list[i];
                        var b = list[j];
                        if (a.FromLink == b.FromLink && a.FromLane == b.FromLane)
                        {
                            continue; // diverging from the same lane
                        }

                        if ((a.ToLink == b.ToLink && a.ToLane == b.ToLane) || Polyline.Crosses(a.Geometry, b.Geometry))
                        {
                            a.Conflicts.Add(b.Id);
                            b.Conflicts.Add(a.Id);
                        }
                    }
                }
            }
        }

        // ---------------------------------------------------------------- signal plans

        /// <summary>
        /// Fixed-time plans, one controller per signal node. Signal nodes linked by short roads form one junction
        /// (#117: OSM has a signal node on each carriageway of a dual carriageway): they share the phase axis, so a
        /// movement passing several of them is green at all of them, and the movements out of links too short to
        /// wait on are green whenever a movement into them is. Left-turn lanes may get green beyond the oncoming
        /// traffic (<see cref="LeftTurnPhase"/>).
        /// </summary>
        private void BuildSignalPlans()
        {
            var byNode = _connectors.ToLookup(c => c.NodeId, StringComparer.Ordinal);
            var signalNodes = _nodes.Values.Where(n => n.Node!.Control == NodeControl.Signal).OrderBy(n => n.Node!.Id, StringComparer.Ordinal).ToList();
            var cluster = SignalClusters(signalNodes);
            var internalLink = (Link l) => cluster.TryGetValue(l.From, out var a) && cluster.TryGetValue(l.To, out var b) && a == b
                && l.Length <= options.SignalClusterMetres;
            var axes = new Dictionary<string, Vec3>(StringComparer.Ordinal);
            var groupOfLink = new Dictionary<string, int>(StringComparer.Ordinal);
            var plans = new List<(GraphNode G, double Cycle, List<SignalGroup> Groups, Dictionary<string, int> GroupOf)>();
            var entries = new Dictionary<string, List<(Link Link, int Axis)>>(StringComparer.Ordinal);

            bool ContinuesOnSameRoad(Link link) =>
                _connectors.Any(c =>
                    c.FromLink == link.Id
                    && c.Turn == Turn.Through
                    && _linkById[c.ToLink] is var next
                    && next.RoadClass == link.RoadClass
                    && (link.Name is null || string.Equals(next.Name, link.Name, StringComparison.Ordinal)));

            bool IsTurnOnlyApproach(Link link) =>
                link.Lanes.Count > 0
                && link.Lanes.All(l => l.Turns != TurnMarkings.None && (l.Turns & TurnMarkings.Through) == 0);

            // Pick each cluster's reference axis from its highest-priority through approach so the main road
            // is consistently axis 0 (phase 1) instead of depending on node ordering.
            foreach (var clusterGroup in signalNodes.GroupBy(n => cluster[n.Node!.Id], StringComparer.Ordinal))
            {
                var external = clusterGroup
                    .SelectMany(g => g.Incoming.Where(l => !internalLink(l) && byNode[g.Node!.Id].Any(c => c.FromLink == l.Id)))
                    .ToList();
                var candidates = external.Count > 0
                    ? external
                    : clusterGroup.SelectMany(g => g.Incoming.Where(l => byNode[g.Node!.Id].Any(c => c.FromLink == l.Id))).ToList();
                if (candidates.Count == 0)
                {
                    continue;
                }

                var reference = candidates
                    .OrderByDescending(l => RoadClasses.Rank(l.RoadClass))
                    .ThenByDescending(ContinuesOnSameRoad)
                    .ThenBy(IsTurnOnlyApproach)
                    .ThenByDescending(l => l.Lanes.Count)
                    .ThenBy(l => l.Id, StringComparer.Ordinal)
                    .First();
                axes[clusterGroup.Key] = Polyline.Direction(reference.Geometry, atEnd: true);
            }

            foreach (var g in signalNodes)
            {
                var node = g.Node!;
                var approaches = g.Incoming.Where(l => byNode[node.Id].Any(c => c.FromLink == l.Id)).ToList();
                if (approaches.Count == 0)
                {
                    continue;
                }

                var root = cluster[node.Id];
                var axis = axes[root];

                var groupOf = approaches.ToDictionary(l => l.Id, l =>
                {
                    var angle = Math.Abs(Polyline.SignedAngle(axis, Polyline.Direction(l.Geometry, atEnd: true)));
                    return angle <= 45 || angle >= 135 ? 0 : 1;
                });

                if (!entries.TryGetValue(root, out var rootEntries))
                {
                    entries[root] = rootEntries = [];
                }

                rootEntries.AddRange(approaches.Where(l => !internalLink(l)).Select(l => (l, groupOf[l.Id])));
                plans.Add((g, options.SignalCycleSeconds, [], groupOf));
            }

            (double First, double Second) AxisGreenSplit(string root, double available)
            {
                if (!entries.TryGetValue(root, out var rootEntries))
                {
                    return (available / 2, available / 2);
                }

                var a0 = rootEntries.Where(e => e.Axis == 0).Select(e => e.Link).ToList();
                var a1 = rootEntries.Where(e => e.Axis == 1).Select(e => e.Link).ToList();
                if (a0.Count == 0 || a1.Count == 0)
                {
                    return (available / 2, available / 2);
                }

                var rank0 = a0.Max(l => RoadClasses.Rank(l.RoadClass));
                var rank1 = a1.Max(l => RoadClasses.Rank(l.RoadClass));
                var cont0 = a0.Any(ContinuesOnSameRoad);
                var cont1 = a1.Any(ContinuesOnSameRoad);
                var turn0 = a0.All(IsTurnOnlyApproach);
                var turn1 = a1.All(IsTurnOnlyApproach);
                var lanes0 = a0.Max(l => l.Lanes.Count);
                var lanes1 = a1.Max(l => l.Lanes.Count);

                if (rank0 == rank1 && cont0 == cont1 && turn0 == turn1 && lanes0 == lanes1)
                {
                    return (available / 2, available / 2);
                }

                var minRank = Math.Min(rank0, rank1);
                var w0 = (1.0 + (0.35 * (rank0 - minRank))) * (cont0 ? 1.25 : 1.0) * (turn0 ? 0.70 : 1.0) * Math.Sqrt(Math.Max(1, lanes0));
                var w1 = (1.0 + (0.35 * (rank1 - minRank))) * (cont1 ? 1.25 : 1.0) * (turn1 ? 0.70 : 1.0) * Math.Sqrt(Math.Max(1, lanes1));
                var share0 = Math.Clamp(w0 / (w0 + w1), 0.30, 0.70);
                var minPhase = Math.Min(12.0, available / 2);
                var g0 = Math.Clamp(Math.Round(available * share0), minPhase, available - minPhase);
                return (g0, available - g0);
            }

            var leftTurns = entries
                .Where(e => !signalNodes.Any(n => cluster[n.Node!.Id] == e.Key && n.OsmId is { } id && overrides.SignalPlans.ContainsKey(id)))
                .ToDictionary(e => e.Key, e => LeftTurnPhase(e.Value), StringComparer.Ordinal);
            for (var i = 0; i < plans.Count; i++)
            {
                var (g, cycle, groups, groupOf) = plans[i];
                var node = g.Node!;
                var approaches = g.Incoming.Where(l => groupOf.ContainsKey(l.Id)).ToList();
                var root = cluster[node.Id];
                var clustered = signalNodes.Count(n => cluster[n.Node!.Id] == root) > 1;
                var used = groupOf.Values.Distinct().Order().ToList();
                if (g.OsmId is { } osmId && overrides.SignalPlans.TryGetValue(osmId, out var plan))
                {
                    cycle = plan.Cycle;
                    var start = 0.0;
                    for (var p = 0; p < plan.PhaseGreen.Count; p++)
                    {
                        groups.Add(new SignalGroup($"{node.Id}:g{p.ToString(System.Globalization.CultureInfo.InvariantCulture)}", [new GreenInterval(start, Math.Min(cycle, start + plan.PhaseGreen[p]))], options.AmberSeconds));
                        start += plan.PhaseGreen[p] + options.AmberSeconds + options.AllRedSeconds;
                    }

                    foreach (var approach in approaches)
                    {
                        groupOf[approach.Id] = _neighbours[approach].End is { } n && plan.ApproachPhase.TryGetValue(n, out var phase)
                            ? Math.Clamp(phase, 0, plan.PhaseGreen.Count - 1)
                            : Math.Min(groupOf[approach.Id], plan.PhaseGreen.Count - 1);
                    }
                }
                else if (used.Count == 1 && !clustered)
                {
                    groups.Add(new SignalGroup($"{node.Id}:g0", [new GreenInterval(0, cycle * 2 / 3)], options.AmberSeconds));
                    foreach (var key in groupOf.Keys)
                    {
                        groupOf[key] = 0;
                    }
                }
                else if (leftTurns.GetValueOrDefault(root) is { } left)
                {
                    // The oncoming traffic stops first, the approach with the left turners goes on until the end.
                    var clearance = options.AmberSeconds + options.AllRedSeconds;
                    var available = cycle - options.LeftTurnGreenSeconds - (3 * clearance);
                    var (phase0, phase1) = AxisGreenSplit(root, available);
                    var phases = new[] { phase0, phase1 };
                    var start = 0.0;
                    var longGreen = new GreenInterval(0, 0);
                    for (var axis = 0; axis < 2; axis++)
                    {
                        var end = start + phases[axis];
                        groups.Add(new SignalGroup($"{node.Id}:g{(axis == 0 ? "0" : "1")}", [new GreenInterval(start, end)], options.AmberSeconds));
                        if (axis == left.Axis)
                        {
                            end += clearance + options.LeftTurnGreenSeconds;
                            longGreen = new GreenInterval(start, end);
                        }

                        start = end + clearance;
                    }

                    groups.Add(new SignalGroup($"{node.Id}:g2", [longGreen], options.AmberSeconds));
                }
                else
                {
                    var clearance = options.AmberSeconds + options.AllRedSeconds;
                    var (phase0, phase1) = AxisGreenSplit(root, cycle - (2 * clearance));
                    var secondStart = phase0 + clearance;
                    groups.Add(new SignalGroup($"{node.Id}:g0", [new GreenInterval(0, phase0)], options.AmberSeconds));
                    groups.Add(new SignalGroup($"{node.Id}:g1", [new GreenInterval(secondStart, secondStart + phase1)], options.AmberSeconds));
                }

                foreach (var (link, group) in groupOf)
                {
                    groupOfLink[link] = group;
                }

                plans[i] = (g, cycle, groups, groupOf);
            }

            // Lanes that go on after the oncoming traffic has stopped, with the group the left-turn phase adds.
            const int longGroup = 2;
            var longLanes = leftTurns.Values.Where(p => p is not null).SelectMany(p => p!.Value.Lanes).ToHashSet();

            // Movements out of short links inside a junction follow the movements into them (#117) per lane:
            // one phase, or a group that is always green only for lanes fed in multiple phases.
            const int always = -1;
            var groupOfLane = new Dictionary<(string Link, int Lane), int>();
            foreach (var (g, _, _, groupOf) in plans)
            {
                foreach (var link in g.Incoming.Where(l => groupOf.ContainsKey(l.Id)))
                {
                    foreach (var lane in link.Lanes)
                    {
                        groupOfLane[(link.Id, lane.Index)] = longLanes.Contains((link.Id, lane.Index))
                            ? longGroup
                            : groupOf[link.Id];
                    }
                }
            }

            // Feeders are found back through further short links and nodes without signals (#126: B3 Krems,
            // signal → 1 m → priority node → 1 m → signal), tracking exact (link, lane) connectivity so an
            // independent turn lane does not inherit always-green from an adjacent through lane.
            List<int> FeederGroups(Link link, int laneIndex, string root, int depth)
            {
                var result = new List<int>();
                foreach (var c in _connectors.Where(c => c.ToLink == link.Id && c.ToLane == laneIndex))
                {
                    var from = _linkById[c.FromLink];
                    if (cluster.TryGetValue(link.From, out var r) && r == root
                        && groupOfLane.TryGetValue((from.Id, c.FromLane), out var group))
                    {
                        result.Add(group);
                    }
                    else if (depth > 0 && !cluster.ContainsKey(link.From) && from.Length < options.SignalChainMetres)
                    {
                        result.AddRange(FeederGroups(from, c.FromLane, root, depth - 1));
                    }
                }

                return result.Distinct().ToList();
            }

            for (var pass = 0; pass < 3; pass++)
            {
                foreach (var (g, _, groups, groupOf) in plans)
                {
                    var root = cluster[g.Node!.Id];
                    foreach (var link in g.Incoming.Where(l => groupOf.ContainsKey(l.Id) && l.Length < options.SignalChainMetres))
                    {
                        foreach (var lane in link.Lanes)
                        {
                            var feeders = FeederGroups(link, lane.Index, root, 3);
                            if (feeders.Count > 0)
                            {
                                // A custom plan of the node before may have phases this node does not have.
                                groupOfLane[(link.Id, lane.Index)] = feeders.Count == 1 && feeders[0] >= 0 && feeders[0] < groups.Count
                                    ? feeders[0]
                                    : always;
                            }
                        }
                    }
                }
            }

            foreach (var (g, cycle, groups, groupOf) in plans)
            {
                var node = g.Node!;
                var nodeConnectors = byNode[node.Id].ToList();
                var needsAlways = false;
                foreach (var c in nodeConnectors)
                {
                    var group = groupOfLane.TryGetValue((c.FromLink, c.FromLane), out var laneGroup)
                        ? laneGroup
                        : groupOf.GetValueOrDefault(c.FromLink);
                    if (group == always)
                    {
                        needsAlways = true;
                        c.SignalGroup = $"{node.Id}:ga";
                    }
                    else
                    {
                        c.SignalGroup = $"{node.Id}:g{group.ToString(System.Globalization.CultureInfo.InvariantCulture)}";
                    }
                }

                if (needsAlways)
                {
                    groups.Add(new SignalGroup($"{node.Id}:ga", [new GreenInterval(0, cycle)], options.AmberSeconds));
                }

                var offset = g.OsmId is { } oid && overrides.SignalPlans.TryGetValue(oid, out var p2) ? p2.Offset : 0;
                _signals.Add(new SignalController(node.Id, cycle, offset, groups));
            }
        }

        /// <summary>
        /// The axis and lanes of a junction that keep green after the oncoming traffic has stopped, or null: left
        /// turners with a lane of their own rarely find a gap in oncoming traffic of several lanes. The time comes
        /// from the oncoming traffic and the side road, so it is only taken where a single lane enters from
        /// the side: with more of them (measured in Krems) or none (Innsbruck) the network as a whole lost traffic.
        /// </summary>
        private (int Axis, HashSet<(string Link, int Lane)> Lanes)? LeftTurnPhase(List<(Link Link, int Axis)> entries)
        {
            var lanesOf = entries.ToDictionary(
                e => e.Link.Id,
                e => _connectors.Where(c => c.FromLink == e.Link.Id).ToLookup(c => c.FromLane),
                StringComparer.Ordinal);
            static bool TurnsLeft(Connector c) => c.Turn is Turn.Left or Turn.SharpLeft or Turn.Reverse;
            int OncomingLanes(Link link, int axis) => entries
                .Where(e => e.Link != link && e.Axis == axis
                    && Math.Abs(Polyline.SignedAngle(Polyline.Direction(link.Geometry, atEnd: true), Polyline.Direction(e.Link.Geometry, atEnd: true))) >= 135)
                .Sum(e => lanesOf[e.Link.Id].Count(lane => lane.Any(c => !TurnsLeft(c))));

            for (var axis = 0; axis < 2; axis++)
            {
                if (entries.Where(e => e.Axis != axis).Sum(e => e.Link.Lanes.Count) != 1)
                {
                    continue;
                }

                var turning = entries
                    .Where(e => e.Axis == axis && OncomingLanes(e.Link, axis) >= 2)
                    .Select(e => (e.Link, Left: lanesOf[e.Link.Id].Where(lane => lane.All(TurnsLeft)).Select(lane => lane.Key).ToList()))
                    .Where(t => t.Left.Count > 0 && t.Left.Count < lanesOf[t.Link.Id].Count)
                    .ToList();
                if (turning.Count > 0)
                {
                    // With left turners on one side only, the other lanes beside them can go on as well.
                    return (axis, turning.SelectMany(t => (turning.Count == 1 ? lanesOf[t.Link.Id].Select(lane => lane.Key) : t.Left).Select(lane => (t.Link.Id, lane))).ToHashSet());
                }
            }

            return null;
        }

        /// <summary>
        /// Signal node id → id of the first node of its cluster: nodes linked by roads up to
        /// <see cref="CompilerOptions.SignalClusterMetres"/>, also through nodes without signals in between
        /// (#126), as long as the whole connection stays that short.
        /// </summary>
        private Dictionary<string, string> SignalClusters(List<GraphNode> signalNodes)
        {
            var parent = signalNodes.ToDictionary(n => n.Node!.Id, n => n.Node!.Id, StringComparer.Ordinal);
            string Find(string id) => parent[id] == id ? id : parent[id] = Find(parent[id]);
            void Union(string x, string y)
            {
                var (a, b) = (Find(x), Find(y));
                if (a != b)
                {
                    // The smaller id is the root, so the cluster's reference node does not depend on link order.
                    (a, b) = string.CompareOrdinal(a, b) < 0 ? (a, b) : (b, a);
                    parent[b] = a;
                }
            }

            foreach (var g in signalNodes)
            {
                var start = g.Node!.Id;
                var queue = new Queue<(GraphNode Node, double Distance)>([(g, 0)]);
                var seen = new HashSet<string>(StringComparer.Ordinal) { start };
                while (queue.Count > 0)
                {
                    var (node, distance) = queue.Dequeue();
                    foreach (var link in node.Outgoing.Where(l => distance + l.Length <= options.SignalClusterMetres))
                    {
                        if (!seen.Add(link.To))
                        {
                            continue;
                        }

                        var next = _byNodeId[link.To];
                        if (parent.ContainsKey(link.To))
                        {
                            Union(start, link.To);
                        }
                        else if (next.Node!.Control != NodeControl.Boundary)
                        {
                            queue.Enqueue((next, distance + link.Length));
                        }
                    }
                }
            }

            return signalNodes.ToDictionary(n => n.Node!.Id, n => Find(n.Node!.Id), StringComparer.Ordinal);
        }
    }
}
