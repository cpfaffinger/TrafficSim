using TrafficSim.Domain.Network;
using TrafficSim.Domain.Network.Compilation;

namespace TrafficSim.Domain.Tests.Network;

public class NetworkCompilerTests
{
    /// <summary>A + junction: main road E-W (2 lanes per direction, signals), side road N-S.</summary>
    private static (RoadNetwork Net, OsmBuilder B) Cross(params (string, string)[] mainTags)
    {
        var b = new OsmBuilder()
            .Node(1, -200, 0).Node(2, 0, 0).Node(3, 200, 0)
            .Node(4, 0, 200).Node(5, 0, -200)
            .Node(6, -20, 0, ("highway", "traffic_signals"));
        var tags = new List<(string, string)> { ("highway", "primary"), ("lanes", "4"), ("name", "Main") };
        tags.AddRange(mainTags);
        b.Way(10, [1, 6, 2, 3], [.. tags]);
        b.Way(11, [4, 2, 5], ("highway", "residential"));
        return (NetworkCompiler.Compile(b.Build(), b.Area()), b);
    }

    [Fact]
    public void Cross_junction_splits_ways_into_directed_links()
    {
        var (net, _) = Cross();

        Assert.Equal(5, net.Nodes.Count);
        Assert.Equal(8, net.Links.Count);
        var junction = Assert.Single(net.Nodes, n => n.OsmId == 2);
        Assert.Equal(NodeControl.Signal, junction.Control);
        Assert.All(net.Nodes.Where(n => n.OsmId != 2), n => Assert.Equal(NodeControl.None, n.Control));
        var eastbound = net.Links.Single(l => l.To == junction.Id && l.Geometry[0].X < -100);
        Assert.Equal(2, eastbound.Lanes.Count);
        Assert.Equal("Main", eastbound.Name);
        Assert.NotNull(eastbound.OppositeLinkId);
        Assert.True(eastbound.OsmForward);
        Assert.False(net.Links.Single(l => l.Id == eastbound.OppositeLinkId).OsmForward);
        Assert.Equal(30, eastbound.NoLaneChangeZone);
        Assert.Contains("speedLimit", eastbound.Assumed);
        Assert.Equal(EdgeMarking.CentreSolid, eastbound.LeftEdge);
        Assert.Equal(LaneMarking.Dashed, Assert.Single(eastbound.Boundaries).Marking);
        // lane 0 is the rightmost: further south for an eastbound link
        Assert.True(eastbound.Lanes[0].Geometry[0].Y < eastbound.Lanes[1].Geometry[0].Y);
        Assert.True(eastbound.Lanes[1].Geometry[0].Y < 0);
        // trimmed at the junction
        Assert.True(eastbound.Geometry[^1].X < -3);
    }

    /// <summary>Seconds of the cycle in which <paramref name="group"/> shows green.</summary>
    private static HashSet<int> GreenSeconds(RoadNetwork net, string group)
    {
        var controller = net.Signals.Single(s => s.Groups.Any(g => g.Id == group));
        var g = controller.Groups.Single(x => x.Id == group);
        return Enumerable.Range(0, (int)controller.Cycle)
            .Where(t => g.Green.Any(i => t >= i.Start && t < i.End))
            .Select(t => (int)((t + controller.Offset) % controller.Cycle))
            .ToHashSet();
    }

    [Fact]
    public void Signal_nodes_linked_through_a_node_without_signals_are_coordinated()
    {
        // #126: B3 in Krems: signal -> 1 m -> priority node (a ramp joins) -> 1 m -> signal. A vehicle
        // must not wait for two signals that are never green together.
        var b = new OsmBuilder()
            .Node(1, -200, -8).Node(21, 0, -8, ("highway", "traffic_signals")).Node(3, 200, -8)
            .Node(6, 200, 8).Node(22, 0, 8, ("highway", "traffic_signals")).Node(8, -200, 8)
            .Node(30, 0, 0).Node(31, 200, 0)
            .Node(4, 0, 200).Node(5, 0, -200)
            .Way(10, [1, 21, 3], ("highway", "primary"), ("oneway", "yes"), ("lanes", "2"))
            .Way(11, [6, 22, 8], ("highway", "primary"), ("oneway", "yes"), ("lanes", "2"))
            .Way(12, [5, 21, 30, 22, 4], ("highway", "secondary"), ("oneway", "yes"))
            .Way(13, [31, 30], ("highway", "service"), ("oneway", "yes"));
        var net = NetworkCompiler.Compile(b.Build(), b.Area());
        var south = net.Nodes.Single(n => n.OsmId == 21).Id;
        var middle = net.Nodes.Single(n => n.OsmId == 30);
        Assert.NotEqual(NodeControl.Signal, middle.Control);

        var toMiddle = net.Links.Single(l => l.OsmWayId == 12 && l.From == south);
        var entry = net.Connectors.First(c => c.NodeId == south && c.ToLink == toMiddle.Id);
        var intoNorth = net.Links.Single(l => l.OsmWayId == 12 && l.From == middle.Id);
        Assert.True(intoNorth.Length < 10, $"{intoNorth.Length}");
        foreach (var exit in net.Connectors.Where(c => c.FromLink == intoNorth.Id))
        {
            Assert.Subset(GreenSeconds(net, exit.SignalGroup!), GreenSeconds(net, entry.SignalGroup!));
        }

        // Pedestrians cross on the outer legs only, never with an always-green group.
        var inside = net.Links.Where(l => l.OsmWayId == 12 && l.Length < 20 && l.From != net.Nodes.Single(n => n.OsmId == 5).Id).Select(l => l.Id).ToHashSet();
        Assert.NotEmpty(inside);
        Assert.DoesNotContain(net.Crossings, x => x.Implicit && x.Links.Any(l => inside.Contains(l.LinkId)));
        Assert.All(net.Crossings.Where(x => x.SignalGroup is not null), x => Assert.True(GreenSeconds(net, x.SignalGroup!).Count < net.Signals[0].Cycle, x.SignalGroup));
    }

    [Fact]
    public void A_signal_facing_one_direction_controls_only_the_junction_ahead_of_it()
    {
        // #139: Manhattan, Park Avenue: traffic_signals:direction=forward 15 m before one junction and
        // 20 m after another one also made the junction behind it a signal.
        var b = new OsmBuilder()
            .Node(1, -200, 0).Node(2, 0, 0).Node(20, 20, 0, ("highway", "traffic_signals"), ("traffic_signals:direction", "forward"))
            .Node(3, 35, 0).Node(4, 235, 0)
            .Node(5, 0, 200).Node(6, 0, -200).Node(7, 35, 200).Node(8, 35, -200)
            .Way(10, [1, 2, 20, 3, 4], ("highway", "primary"))
            .Way(11, [5, 2, 6], ("highway", "residential"))
            .Way(12, [7, 3, 8], ("highway", "residential"));
        var net = NetworkCompiler.Compile(b.Build(), b.Area());

        Assert.Equal(NodeControl.Signal, net.Nodes.Single(n => n.OsmId == 3).Control);
        Assert.NotEqual(NodeControl.Signal, net.Nodes.Single(n => n.OsmId == 2).Control);

        var backward = new OsmBuilder()
            .Node(1, -200, 0).Node(2, 0, 0).Node(20, 20, 0, ("highway", "traffic_signals"), ("traffic_signals:direction", "backward"))
            .Node(3, 35, 0).Node(4, 235, 0)
            .Node(5, 0, 200).Node(6, 0, -200).Node(7, 35, 200).Node(8, 35, -200)
            .Way(10, [1, 2, 20, 3, 4], ("highway", "primary"))
            .Way(11, [5, 2, 6], ("highway", "residential"))
            .Way(12, [7, 3, 8], ("highway", "residential"));
        var net2 = NetworkCompiler.Compile(backward.Build(), backward.Area());
        Assert.Equal(NodeControl.Signal, net2.Nodes.Single(n => n.OsmId == 2).Control);
        Assert.NotEqual(NodeControl.Signal, net2.Nodes.Single(n => n.OsmId == 3).Control);
    }

    [Fact]
    public void Signals_where_ways_join_just_before_a_junction_control_the_junction()
    {
        // #135: Linz, Ziegeleistrasse x Waldeggstrasse: a signal on each approach, each on the node where
        // the approach way joins the short junction way. The junction stayed a priority junction inside
        // three uncoordinated signals; the minor road never got through.
        var b = new OsmBuilder()
            .Node(1, -200, 0).Node(3, 200, 0).Node(4, 0, 200).Node(5, 0, -200).Node(2, 0, 0)
            .Node(61, -2, 0, ("highway", "traffic_signals"))
            .Node(62, 2, 0, ("highway", "traffic_signals"))
            .Node(63, 0, 15, ("highway", "traffic_signals"))
            .Way(10, [1, 61], ("highway", "secondary"))
            .Way(11, [61, 2, 62], ("highway", "secondary"))
            .Way(12, [62, 3], ("highway", "secondary"))
            .Way(13, [4, 63], ("highway", "primary"))
            .Way(14, [63, 2, 5], ("highway", "primary"));
        var net = NetworkCompiler.Compile(b.Build(), b.Area());

        var junction = net.Nodes.Single(n => n.OsmId == 2);
        Assert.Equal(NodeControl.Signal, junction.Control);
        Assert.All(net.Nodes.Where(n => n.OsmId is 61 or 62 or 63), n => Assert.NotEqual(NodeControl.Signal, n.Control));
        var atJunction = net.Connectors.Where(c => c.NodeId == junction.Id).ToList();
        Assert.All(atJunction, c => Assert.Equal(ConnectorPriority.Signal, c.Priority));
        string Group(long way) => atJunction.First(c => net.Links.Single(l => l.Id == c.FromLink).OsmWayId == way).SignalGroup!;
        Assert.NotEqual(Group(11), Group(14));
    }

    [Fact]
    public void A_junction_fed_only_by_signals_a_few_metres_away_is_part_of_the_signalised_junction()
    {
        // #149: Barcelona, Placa del Cinc d'Oros: every approach of the inner node comes straight from a
        // signalised node 1-3 m away; as a priority junction one green stream waited for the other forever.
        var b = new OsmBuilder()
            .Node(1, -200, 0).Node(2, 0, 0, ("highway", "traffic_signals")).Node(3, 3, 0).Node(4, 200, 0)
            .Node(5, 0, -200)
            .Node(6, 3, 200).Node(7, 3, 3, ("highway", "traffic_signals")).Node(8, 3, -200)
            .Node(9, 200, 3)
            .Way(10, [1, 2, 3, 4], ("highway", "primary"), ("oneway", "yes"))
            .Way(11, [5, 2], ("highway", "residential"), ("oneway", "yes"))
            .Way(12, [6, 7, 3, 8], ("highway", "secondary"), ("oneway", "yes"))
            .Way(13, [9, 7], ("highway", "residential"), ("oneway", "yes"));
        var net = NetworkCompiler.Compile(b.Build(), b.Area());

        var inner = net.Nodes.Single(n => n.OsmId == 3);
        Assert.Equal(NodeControl.Signal, inner.Control);
        Assert.All(net.Connectors.Where(c => c.NodeId == inner.Id), c => Assert.Equal(ConnectorPriority.Signal, c.Priority));
    }

    [Fact]
    public void Signal_nodes_of_one_junction_run_a_coordinated_plan()
    {
        // #117: a side road crossing a dual carriageway (carriageways 16 m apart): OSM has a
        // signal node on each carriageway, linked by short side-road links.
        var b = new OsmBuilder()
            .Node(1, -200, -8).Node(21, 0, -8, ("highway", "traffic_signals")).Node(3, 200, -8)
            .Node(6, 200, 8).Node(22, 0, 8, ("highway", "traffic_signals")).Node(8, -200, 8)
            .Node(4, 0, 200).Node(5, 0, -200)
            .Way(10, [1, 21, 3], ("highway", "primary"), ("oneway", "yes"), ("lanes", "2"))
            .Way(11, [6, 22, 8], ("highway", "primary"), ("oneway", "yes"), ("lanes", "2"))
            .Way(12, [4, 22, 21, 5], ("highway", "secondary"));
        var net = NetworkCompiler.Compile(b.Build(), b.Area());
        var south = net.Nodes.Single(n => n.OsmId == 21).Id;
        var north = net.Nodes.Single(n => n.OsmId == 22).Id;
        Assert.Equal(2, net.Signals.Count);

        HashSet<int> Approach(string node, Func<Link, bool> from) =>
            GreenSeconds(net, net.Connectors.First(c => c.NodeId == node && from(net.Links.Single(l => l.Id == c.FromLink))).SignalGroup!);
        // Both carriageways share one phase, the side road the other one at both nodes.
        var eastbound = Approach(south, l => l.OsmWayId == 10);
        var westbound = Approach(north, l => l.OsmWayId == 11);
        Assert.Equal(eastbound, westbound);
        var fromNorth = Approach(north, l => l.OsmWayId == 12);
        var fromSouth = Approach(south, l => l.OsmWayId == 12 && l.From != north);
        Assert.Equal(fromNorth, fromSouth);
        Assert.Empty(fromNorth.Intersect(eastbound));

        // Vehicles never have to stop on the short links between the nodes: the movements out of
        // such a link are green whenever a movement into it is.
        var inner = net.Links.Where(l => l.OsmWayId == 12 && new[] { l.From, l.To }.All(n => n == north || n == south)).ToList();
        Assert.Equal(2, inner.Count);
        Assert.All(inner, l => Assert.True(l.Length < 10, $"{l.Length}"));
        foreach (var link in inner)
        {
            foreach (var into in net.Connectors.Where(c => c.ToLink == link.Id))
            {
                foreach (var outOf in net.Connectors.Where(c => c.FromLink == link.Id && c.FromLane == into.ToLane))
                {
                    Assert.Subset(GreenSeconds(net, outOf.SignalGroup!), GreenSeconds(net, into.SignalGroup!));
                }
            }
        }
    }

    /// <summary>
    /// A main road (E-W, two lanes per direction) with a left-turn lane for eastbound traffic into a side road
    /// whose approach has <paramref name="sideLanes"/> lanes.
    /// </summary>
    private static RoadNetwork LeftTurnLane(int sideLanes, CompilerOverrides? overrides = null)
    {
        var b = new OsmBuilder()
            .Node(1, -200, 0).Node(2, 0, 0, ("highway", "traffic_signals")).Node(3, 200, 0).Node(4, 0, 200)
            .Way(10, [1, 2], ("highway", "primary"), ("lanes", "5"), ("lanes:forward", "3"), ("lanes:backward", "2"), ("turn:lanes:forward", "left|through|through"))
            .Way(11, [2, 3], ("highway", "primary"), ("lanes", "4"))
            .Way(12, [4, 2], ("highway", "secondary"), ("lanes", $"{sideLanes + 1}"), ("lanes:forward", $"{sideLanes}"), ("lanes:backward", "1"));
        return NetworkCompiler.Compile(b.Build(), b.Area(), overrides: overrides);
    }

    [Fact]
    public void A_left_turn_lane_gets_green_after_the_oncoming_traffic_has_stopped()
    {
        // Krems, B3: left turners only found gaps in the oncoming traffic of two lanes, one vehicle per cycle.
        var net = LeftTurnLane(sideLanes: 1);
        var signal = Assert.Single(net.Signals);
        HashSet<int> Green(long way, Turn turn)
        {
            var link = net.Links.Single(l => l.OsmWayId == way && l.To == signal.NodeId);
            return GreenSeconds(net, net.Connectors.First(c => c.FromLink == link.Id && c.Turn == turn).SignalGroup!);
        }

        var left = Green(10, Turn.Left);
        var oncoming = Green(11, Turn.Through);
        var side = Green(12, Turn.Left);
        Assert.True(oncoming.IsProperSubsetOf(left));
        Assert.Equal(13, left.Count(t => t >= oncoming.Max() + 1 + 3 + 2));
        Assert.Equal(left, Green(10, Turn.Through)); // nothing stops the rest of the approach
        Assert.True(oncoming.Count > side.Count, $"main road ({oncoming.Count} s) should get more green than minor side road ({side.Count} s)");
        Assert.Equal(left.Max() + 1 + 3 + 2, side.Min());
        Assert.Equal(90, side.Max() + 1 + 3 + 2);

        // Pedestrians cross the approach only while all of it is red.
        var approach = net.Links.Single(l => l.OsmWayId == 10 && l.To == signal.NodeId);
        var crossing = net.Crossings.Single(x => x.SignalGroup is not null && x.Links.Any(l => l.LinkId == approach.Id));
        Assert.Empty(GreenSeconds(net, crossing.SignalGroup!).Intersect(left));
    }

    [Fact]
    public void Main_through_highway_gets_more_green_than_a_turning_ramp_approach()
    {
        // Krems B3 pattern: a multi-lane trunk corridor crossed by a turn-only trunk_link off-ramp.
        var b = new OsmBuilder()
            .Node(1, -200, 0).Node(2, 0, 0, ("highway", "traffic_signals")).Node(3, 200, 0).Node(4, 0, 120)
            .Way(10, [1, 2, 3], ("highway", "trunk"), ("oneway", "yes"), ("lanes", "3"), ("name", "B3"))
            .Way(11, [4, 2], ("highway", "trunk_link"), ("oneway", "yes"), ("lanes", "2"), ("turn:lanes", "left|left"));
        var net = NetworkCompiler.Compile(b.Build(), b.Area());

        var signal = Assert.Single(net.Signals);
        var mainLink = net.Links.Single(l => l.OsmWayId == 10 && l.To == signal.NodeId);
        var rampLink = net.Links.Single(l => l.OsmWayId == 11 && l.To == signal.NodeId);
        var mainGroup = net.Connectors.First(c => c.FromLink == mainLink.Id).SignalGroup!;
        var rampGroup = net.Connectors.First(c => c.FromLink == rampLink.Id).SignalGroup!;
        var mainGreen = GreenSeconds(net, mainGroup).Count;
        var rampGreen = GreenSeconds(net, rampGroup).Count;

        Assert.True(mainGroup.EndsWith(":g0", StringComparison.Ordinal), $"main road should be phase 1 (g0), got {mainGroup}");
        Assert.True(mainGreen > rampGreen + 15, $"main ({mainGreen} s) should clearly dominate ramp ({rampGreen} s)");
    }

    [Fact]
    public void Slight_right_slip_road_uses_only_the_right_turn_lane_not_through_lanes()
    {
        // Krems B3 westbound at n19: "through|through|right" diverging into main trunk (through) and slip road (slight_right).
        var b = new OsmBuilder()
            .Node(1, 200, 0).Node(2, 0, 0, ("highway", "traffic_signals")).Node(3, -200, 0).Node(4, -100, 60)
            .Way(10, [1, 2], ("highway", "trunk"), ("oneway", "yes"), ("lanes", "3"), ("turn:lanes", "through|through|right"))
            .Way(11, [2, 3], ("highway", "trunk"), ("oneway", "yes"), ("lanes", "2"))
            .Way(12, [2, 4], ("highway", "trunk_link"), ("oneway", "yes"), ("lanes", "1"));
        var net = NetworkCompiler.Compile(b.Build(), b.Area());

        var approach = net.Links.Single(l => l.OsmWayId == 10);
        var slip = net.Links.Single(l => l.OsmWayId == 12);
        var slipSources = net.Connectors.Where(c => c.FromLink == approach.Id && c.ToLink == slip.Id).Select(c => c.FromLane).Distinct().ToList();
        Assert.Equal([0], slipSources);
    }

    [Fact]
    public void No_left_turn_phase_at_the_expense_of_a_side_road_with_several_lanes()
    {
        Assert.Equal(2, Assert.Single(LeftTurnLane(sideLanes: 2).Signals).Groups.Count);
    }

    [Fact]
    public void No_left_turn_phase_where_no_traffic_enters_from_the_side()
    {
        // Innsbruck: the time was taken from the oncoming traffic only. Dual carriageway, side road leading away.
        var b = new OsmBuilder()
            .Node(1, -200, -8).Node(21, 0, -8, ("highway", "traffic_signals")).Node(3, 200, -8)
            .Node(6, 200, 8).Node(22, 0, 8, ("highway", "traffic_signals")).Node(8, -200, 8).Node(4, 0, 200)
            .Way(10, [1, 21], ("highway", "primary"), ("oneway", "yes"), ("turn:lanes", "left|through|through"))
            .Way(13, [21, 3], ("highway", "primary"), ("oneway", "yes"), ("lanes", "2"))
            .Way(11, [6, 22, 8], ("highway", "primary"), ("oneway", "yes"), ("lanes", "2"))
            .Way(12, [21, 22, 4], ("highway", "secondary"), ("oneway", "yes"));
        var net = NetworkCompiler.Compile(b.Build(), b.Area());
        Assert.Equal(2, net.Signals.Count);
        Assert.DoesNotContain(net.Signals.SelectMany(s => s.Groups), g => g.Id.EndsWith(":g2", StringComparison.Ordinal));
    }

    [Fact]
    public void A_custom_signal_plan_is_not_given_a_left_turn_phase()
    {
        var overrides = new CompilerOverrides();
        overrides.SignalPlans[2] = new SignalPlanOverride(80, 0, [40, 30], new Dictionary<long, int>());
        var signal = Assert.Single(LeftTurnLane(sideLanes: 1, overrides).Signals);
        Assert.Equal([40.0, 30.0], signal.Groups.Select(g => g.Green.Sum(i => i.End - i.Start)));
    }

    [Fact]
    public void Signalised_junction_gets_connectors_conflicts_and_two_phase_plan()
    {
        var (net, _) = Cross();
        var junction = net.Nodes.Single(n => n.OsmId == 2);

        var connectors = net.Connectors.Where(c => c.NodeId == junction.Id).ToList();
        Assert.All(connectors, c => Assert.Equal(ConnectorPriority.Signal, c.Priority));
        Assert.DoesNotContain(connectors, c => c.Turn == Turn.Reverse);
        var signal = Assert.Single(net.Signals);
        Assert.Equal(2, signal.Groups.Count);
        Assert.Equal(90, signal.Cycle);
        var mainGroup = connectors.First(c => net.Links.First(l => l.Id == c.FromLink).RoadClass == RoadClass.Primary).SignalGroup;
        var sideGroup = connectors.First(c => net.Links.First(l => l.Id == c.FromLink).RoadClass == RoadClass.Residential).SignalGroup;
        Assert.NotEqual(mainGroup, sideGroup);
        // eastbound left turn conflicts with westbound through
        var east = net.Links.Single(l => l.To == junction.Id && l.Geometry[0].X < -100);
        var west = net.Links.Single(l => l.To == junction.Id && l.Geometry[0].X > 100);
        var left = connectors.First(c => c.FromLink == east.Id && c.Turn == Turn.Left);
        Assert.Equal(1, left.FromLane);
        var oncoming = connectors.Where(c => c.FromLink == west.Id && c.Turn == Turn.Through);
        Assert.Contains(oncoming, c => left.Conflicts.Contains(c.Id));
        Assert.Contains(connectors, c => c.FromLink == east.Id && c.Turn == Turn.Right && c.FromLane == 0);
        Assert.Equal(2, connectors.Count(c => c.FromLink == east.Id && c.Turn == Turn.Through));
    }

    [Fact]
    public void Turn_lane_markings_select_source_lanes()
    {
        var b = new OsmBuilder()
            .Node(1, -200, 0).Node(2, 0, 0).Node(3, 200, 0).Node(4, 0, 200)
            .Way(10, [1, 2], ("highway", "primary"), ("oneway", "yes"), ("turn:lanes", "left|through|through;right"))
            .Way(11, [2, 3], ("highway", "primary"), ("oneway", "yes"), ("lanes", "2"))
            .Way(12, [2, 4], ("highway", "secondary"));
        var net = NetworkCompiler.Compile(b.Build(), b.Area());

        var approach = net.Links.Single(l => l.OsmWayId == 10);
        Assert.Equal(3, approach.Lanes.Count);
        Assert.Equal(TurnMarkings.Left, approach.Lanes[2].Turns);
        var fromApproach = net.Connectors.Where(c => c.FromLink == approach.Id).ToList();
        Assert.Equal([2], fromApproach.Where(c => c.Turn == Turn.Left).Select(c => c.FromLane));
        Assert.Equal([0, 1], fromApproach.Where(c => c.Turn == Turn.Through).Select(c => c.FromLane).Order());
        Assert.Equal(NodeControl.Priority, net.Nodes.Single(n => n.OsmId == 2).Control);
    }

    [Fact]
    public void Marked_lanes_continue_where_the_way_is_split_before_the_junction()
    {
        // #118: B3 in Krems; the arrows for the exit ahead are already on the way before it.
        var b = new OsmBuilder()
            .Node(1, -200, 0).Node(2, 0, 0).Node(3, 200, 0)
            .Way(10, [1, 2], ("highway", "trunk"), ("oneway", "yes"), ("turn:lanes", "through|slight_right"))
            .Way(11, [2, 3], ("highway", "trunk"), ("oneway", "yes"), ("turn:lanes", "through|slight_right"));
        var net = NetworkCompiler.Compile(b.Build(), b.Area());

        var approach = net.Links.Single(l => l.OsmWayId == 10);
        var pairs = net.Connectors.Where(c => c.FromLink == approach.Id).Select(c => (c.FromLane, c.ToLane)).Order();
        Assert.Equal([(0, 0), (1, 1)], pairs);
    }

    [Theory]
    [InlineData("left|left|through|through", "left|left|through|through|right", new[] { 0, 0, 1, 2, 3 })]
    [InlineData("left|through", "left|left|through", new[] { 0, 1, 1 })]
    [InlineData("", "", new[] { 0, 1, 1 })]
    public void A_widening_road_adds_its_lane_where_the_arrows_show_it(string before, string after, int[] fromLaneOfTarget)
    {
        // #165: Copenhagen, Kalvebod Brygge: left|left|through|through widens to a right turn lane on the
        // right; the left turn lanes went on as through lanes. Without arrows the lane is added on the left.
        var lanesBefore = before.Length == 0 ? 2 : before.Split('|').Length;
        var lanesAfter = after.Length == 0 ? 3 : after.Split('|').Length;
        var b = new OsmBuilder()
            .Node(1, -200, 0).Node(2, 0, 0).Node(3, 200, 0)
            .Way(10, [1, 2], [("highway", "primary"), ("oneway", "yes"), ("lanes", $"{lanesBefore}"), .. Arrows(before)])
            .Way(11, [2, 3], [("highway", "primary"), ("oneway", "yes"), ("lanes", $"{lanesAfter}"), .. Arrows(after)]);
        var net = NetworkCompiler.Compile(b.Build(), b.Area());

        var approach = net.Links.Single(l => l.OsmWayId == 10);
        var pairs = net.Connectors.Where(c => c.FromLink == approach.Id).OrderBy(c => c.ToLane).Select(c => (c.FromLane, c.ToLane)).ToList();
        Assert.Equal(fromLaneOfTarget.Select((from, to) => (from, to)), pairs);

        static (string, string)[] Arrows(string turnLanes) => turnLanes.Length == 0 ? [] : [("turn:lanes", turnLanes)];
    }

    [Theory]
    [InlineData("through|slight_right")]
    [InlineData("none|slight_right")]
    [InlineData("|slight_right")]
    public void Marked_lanes_split_at_a_fork_by_their_arrows(string turnLanes)
    {
        var b = new OsmBuilder()
            .Node(1, -200, 0).Node(2, 0, 0).Node(3, 200, 30).Node(4, 200, -40)
            .Way(10, [1, 2], ("highway", "trunk"), ("oneway", "yes"), ("turn:lanes", turnLanes))
            .Way(11, [2, 3], ("highway", "trunk"), ("oneway", "yes"), ("lanes", "1"))
            .Way(12, [2, 4], ("highway", "trunk_link"), ("oneway", "yes"), ("lanes", "1"));
        var net = NetworkCompiler.Compile(b.Build(), b.Area());

        var approach = net.Links.Single(l => l.OsmWayId == 10);
        var fromApproach = net.Connectors.Where(c => c.FromLink == approach.Id).ToList();
        Assert.All(fromApproach, c => Assert.Equal(Turn.Through, c.Turn));
        Assert.Equal([1], fromApproach.Where(c => c.ToLink == net.Links.Single(l => l.OsmWayId == 11).Id).Select(c => c.FromLane));
        Assert.Equal([0], fromApproach.Where(c => c.ToLink == net.Links.Single(l => l.OsmWayId == 12).Id).Select(c => c.FromLane));
    }

    [Fact]
    public void A_lane_with_arrows_for_both_branches_of_a_fork_feeds_both()
    {
        // #166: Stockholm, Centralbron: through|through;right|right forks into the bridge and a ramp; the
        // through;right lane only fed the ramp, so the bridge had a single lane from three.
        var b = new OsmBuilder()
            .Node(1, -200, 0).Node(2, 0, 0).Node(3, 200, 30).Node(4, 200, -40)
            .Way(10, [1, 2], ("highway", "trunk"), ("oneway", "yes"), ("turn:lanes", "through|through;right|right"))
            .Way(11, [2, 3], ("highway", "trunk"), ("oneway", "yes"), ("lanes", "1"))
            .Way(12, [2, 4], ("highway", "trunk_link"), ("oneway", "yes"), ("lanes", "2"));
        var net = NetworkCompiler.Compile(b.Build(), b.Area());

        var approach = net.Links.Single(l => l.OsmWayId == 10);
        var fromApproach = net.Connectors.Where(c => c.FromLink == approach.Id).ToList();
        int[] FromLanesTo(long way) => fromApproach.Where(c => c.ToLink == net.Links.Single(l => l.OsmWayId == way).Id).Select(c => c.FromLane).Distinct().Order().ToArray();
        Assert.Equal([1, 2], FromLanesTo(11));
        Assert.Equal([0, 1], FromLanesTo(12));
    }

    [Fact]
    public void Every_lane_leads_somewhere_when_no_arrow_fits()
    {
        // Arrows that match no movement at the node (mapping errors) must not strand a lane.
        var b = new OsmBuilder()
            .Node(1, -200, 0).Node(2, 0, 0).Node(3, 200, 0).Node(4, 0, -200)
            .Way(10, [1, 2], ("highway", "primary"), ("oneway", "yes"), ("turn:lanes", "left|left|through"))
            .Way(11, [2, 3], ("highway", "primary"), ("oneway", "yes"), ("lanes", "1"))
            .Way(12, [2, 4], ("highway", "primary"), ("oneway", "yes"), ("lanes", "1"));
        var net = NetworkCompiler.Compile(b.Build(), b.Area());

        var approach = net.Links.Single(l => l.OsmWayId == 10);
        var lanes = net.Connectors.Where(c => c.FromLink == approach.Id).Select(c => c.FromLane).Distinct().Order();
        Assert.Equal([0, 1, 2], lanes);
    }

    [Fact]
    public void Priority_junction_major_road_has_right_of_way()
    {
        var b = new OsmBuilder()
            .Node(1, -200, 0).Node(2, 0, 0).Node(3, 200, 0).Node(4, 0, 200).Node(5, 0, 20, ("highway", "stop"))
            .Way(10, [1, 2, 3], ("highway", "secondary"))
            .Way(11, [4, 5, 2], ("highway", "residential"));
        var net = NetworkCompiler.Compile(b.Build(), b.Area());
        var j = net.Nodes.Single(n => n.OsmId == 2).Id;

        var main = net.Connectors.Where(c => c.NodeId == j && net.Links.First(l => l.Id == c.FromLink).OsmWayId == 10).ToList();
        Assert.Contains(main, c => c.Priority == ConnectorPriority.Major && c.Turn == Turn.Through);
        Assert.All(main.Where(c => c.Turn == Turn.Left), c => Assert.Equal(ConnectorPriority.Minor, c.Priority));
        var side = net.Connectors.Where(c => c.NodeId == j && net.Links.First(l => l.Id == c.FromLink).OsmWayId == 11);
        // the stop sign is 20 m before the junction on the southbound approach
        Assert.All(side, c => Assert.Equal(ConnectorPriority.Stop, c.Priority));
    }

    [Fact]
    public void Equal_minor_streets_use_right_before_left()
    {
        var b = new OsmBuilder()
            .Node(1, -100, 0).Node(2, 0, 0).Node(3, 100, 0).Node(4, 0, 100)
            .Way(10, [1, 2, 3], ("highway", "residential"))
            .Way(11, [2, 4], ("highway", "residential"));
        var net = NetworkCompiler.Compile(b.Build(), b.Area());

        Assert.Equal(NodeControl.RightBeforeLeft, net.Nodes.Single(n => n.OsmId == 2).Control);
        Assert.All(net.Connectors.Where(c => c.NodeId == net.Nodes.Single(n => n.OsmId == 2).Id), c => Assert.Equal(ConnectorPriority.RightBeforeLeft, c.Priority));
    }

    [Fact]
    public void All_way_stop_and_level_crossing()
    {
        var b = new OsmBuilder()
            .Node(1, -100, 0).Node(2, 0, 0, ("highway", "stop"), ("stop", "all")).Node(3, 100, 0).Node(4, 0, 100)
            .Node(5, 50, 0, ("railway", "level_crossing"))
            .Way(10, [1, 2, 5, 3], ("highway", "tertiary"))
            .Way(11, [2, 4], ("highway", "tertiary"));
        var net = NetworkCompiler.Compile(b.Build(), b.Area());

        Assert.Equal(NodeControl.AllWayStop, net.Nodes.Single(n => n.OsmId == 2).Control);
        Assert.Equal(NodeControl.LevelCrossing, net.Nodes.Single(n => n.OsmId == 5).Control);
        Assert.All(net.Connectors.Where(c => c.NodeId == net.Nodes.Single(n => n.OsmId == 5).Id), c => Assert.Equal(ConnectorPriority.Stop, c.Priority));
    }

    [Fact]
    public void Roundabout_ring_is_one_way_and_entries_yield()
    {
        var b = new OsmBuilder()
            .Node(1, 20, 0).Node(2, 0, 20).Node(3, -20, 0).Node(4, 0, -20)
            .Node(11, 150, 0).Node(13, -150, 0)
            .Way(100, [1, 2, 3, 4, 1], ("highway", "secondary"), ("junction", "roundabout"))
            .Way(101, [11, 1], ("highway", "secondary"))
            .Way(103, [13, 3], ("highway", "secondary"));
        var net = NetworkCompiler.Compile(b.Build(), b.Area());

        var ring = net.Links.Where(l => l.Roundabout).ToList();
        Assert.NotEmpty(ring);
        Assert.Null(ring[0].OppositeLinkId);
        var entryNode = net.Nodes.Single(n => n.OsmId == 1);
        Assert.Equal(NodeControl.Roundabout, entryNode.Control);
        var atEntry = net.Connectors.Where(c => c.NodeId == entryNode.Id).ToList();
        Assert.Contains(atEntry, c => c.Priority == ConnectorPriority.RoundaboutEntry);
        Assert.Contains(atEntry, c => c.Priority == ConnectorPriority.RoundaboutRing);
        // entering vehicles conflict with ring traffic continuing past the entry
        var entry = atEntry.First(c => c.Priority == ConnectorPriority.RoundaboutEntry);
        Assert.NotEmpty(entry.Conflicts);
    }

    [Fact]
    public void Circular_junctions_without_signs_give_way_to_the_right_not_to_the_ring()
    {
        // #136: Paris, Place du General Brocard (junction=circular): the roundabout rule does not apply,
        // so entering traffic is not made to yield to the ring (it waited 800 s behind a signal).
        var b = new OsmBuilder()
            .Node(1, 20, 0).Node(2, 0, 20).Node(3, -20, 0).Node(4, 0, -20)
            .Node(11, 150, 0).Node(13, -150, 0)
            .Way(100, [1, 2, 3, 4, 1], ("highway", "tertiary"), ("junction", "circular"))
            .Way(101, [11, 1], ("highway", "residential"))
            .Way(103, [13, 3], ("highway", "residential"));
        var net = NetworkCompiler.Compile(b.Build(), b.Area());

        Assert.Contains(net.Links, l => l.Roundabout);
        var entryNode = net.Nodes.Single(n => n.OsmId == 1);
        Assert.Equal(NodeControl.RightBeforeLeft, entryNode.Control);
        Assert.All(net.Connectors.Where(c => c.NodeId == entryNode.Id), c => Assert.Equal(ConnectorPriority.RightBeforeLeft, c.Priority));
    }

    [Fact]
    public void Signed_entries_of_a_circular_junction_yield_to_the_ring()
    {
        var b = new OsmBuilder()
            .Node(1, 20, 0).Node(2, 0, 20).Node(3, -20, 0).Node(4, 0, -20)
            .Node(11, 150, 0).Node(13, -150, 0)
            .Node(21, 40, 0, ("highway", "give_way"))
            .Way(100, [1, 2, 3, 4, 1], ("highway", "tertiary"), ("junction", "circular"))
            .Way(101, [11, 21, 1], ("highway", "residential"))
            .Way(103, [13, 3], ("highway", "residential"));
        var net = NetworkCompiler.Compile(b.Build(), b.Area());

        var entryNode = net.Nodes.Single(n => n.OsmId == 1);
        Assert.Equal(NodeControl.Priority, entryNode.Control);
        var atEntry = net.Connectors.Where(c => c.NodeId == entryNode.Id).ToList();
        var entry = net.Links.Single(l => l.OsmWayId == 101 && l.To == entryNode.Id);
        Assert.All(atEntry.Where(c => c.FromLink == entry.Id), c => Assert.Equal(ConnectorPriority.Minor, c.Priority));
        Assert.Contains(atEntry, c => c.FromLink != entry.Id && c.Priority == ConnectorPriority.Major);
    }

    [Theory]
    [InlineData(8, 12.0)] // ~45 m ring: too tight for articulated trucks (#125)
    [InlineData(20, null)] // ~113 m ring
    public void Tight_roundabout_rings_get_an_assumed_length_limit(double radius, double? maxLength)
    {
        var b = new OsmBuilder()
            .Node(1, radius, 0).Node(2, 0, radius).Node(3, -radius, 0).Node(4, 0, -radius)
            .Node(11, 150, 0).Node(13, -150, 0)
            .Way(100, [1, 2, 3, 4, 1], ("highway", "secondary"), ("junction", "roundabout"))
            .Way(101, [11, 1], ("highway", "secondary"), ("maxweight", "7.5"))
            .Way(103, [13, 3], ("highway", "secondary"));
        var net = NetworkCompiler.Compile(b.Build(), b.Area());

        Assert.All(net.Links.Where(l => l.Roundabout), l =>
        {
            Assert.Equal(maxLength, l.Limits?.MaxLength);
            Assert.Equal(maxLength is not null, l.Assumed.Contains("maxLength"));
        });
        Assert.All(net.Links.Where(l => l.OsmWayId == 101), l => Assert.Equal(7.5, l.Limits?.MaxWeight));
        Assert.All(net.Links.Where(l => l.OsmWayId == 103), l => Assert.Null(l.Limits));
    }

    [Fact]
    public void Mini_roundabout_node()
    {
        var b = new OsmBuilder()
            .Node(1, -100, 0).Node(2, 0, 0, ("highway", "mini_roundabout")).Node(3, 100, 0).Node(4, 0, 100)
            .Way(10, [1, 2, 3], ("highway", "residential"))
            .Way(11, [2, 4], ("highway", "residential"));
        var net = NetworkCompiler.Compile(b.Build(), b.Area());

        Assert.Equal(NodeControl.Roundabout, net.Nodes.Single(n => n.OsmId == 2).Control);
        Assert.All(net.Connectors.Where(c => c.NodeId == net.Nodes.Single(n => n.OsmId == 2).Id), c => Assert.Equal(ConnectorPriority.RoundaboutEntry, c.Priority));
    }

    [Fact]
    public void Bridge_over_street_forms_no_junction_and_is_elevated()
    {
        var b = new OsmBuilder()
            .Node(1, -200, 50).Node(2, -60, 50).Node(3, 60, 50).Node(4, 200, 50)
            .Node(5, 0, -200).Node(6, 0, 200)
            .Way(20, [1, 2], ("highway", "motorway"))
            .Way(21, [2, 3], ("highway", "motorway"), ("bridge", "yes"), ("layer", "1"))
            .Way(22, [3, 4], ("highway", "motorway"))
            .Way(30, [5, 6], ("highway", "residential"));
        var net = NetworkCompiler.Compile(b.Build(), b.Area());

        var bridge = net.Links.Single(l => l.OsmWayId == 21);
        Assert.Equal(Structure.Bridge, bridge.Structure);
        Assert.Equal(1, bridge.Layer);
        Assert.Equal(0, net.Nodes.Single(n => n.OsmId == 2).Position.Z);
        Assert.InRange(Polyline.PointAt(bridge.Lanes[0].Geometry, 60).Z, 5.9, 6.01);
        var street = net.Links.Where(l => l.OsmWayId == 30).ToList();
        Assert.Equal(2, street.Count);
        Assert.All(street, l => Assert.DoesNotContain(net.Connectors, c => c.FromLink == l.Id && net.Links.First(o => o.Id == c.ToLink).OsmWayId != 30));
        Assert.DoesNotContain(net.Connectors, c => net.Links.First(l => l.Id == c.FromLink).OsmWayId == 21 && net.Links.First(l => l.Id == c.ToLink).OsmWayId == 30);
        Assert.Equal(2, bridge.Lanes.Count); // motorway default, one-way
        Assert.Equal(EdgeMarking.Edge, bridge.LeftEdge);
    }

    [Fact]
    public void Ways_are_clipped_to_the_area_with_boundary_nodes()
    {
        var b = new OsmBuilder()
            .Node(1, -500, 0).Node(2, 0, 0).Node(3, 500, 0)
            .Way(10, [1, 2, 3], ("highway", "primary"));
        var net = NetworkCompiler.Compile(b.Build(), b.Area(100));

        var boundaries = net.Nodes.Where(n => n.Control == NodeControl.Boundary).ToList();
        Assert.Equal(2, boundaries.Count);
        Assert.All(boundaries, n => Assert.InRange(Math.Abs(n.Position.X), 99, 101));
        Assert.DoesNotContain(net.Connectors, c => boundaries.Any(n => n.Id == c.NodeId));
        Assert.Equal(2, net.Links.Count); // one clipped piece, two directions
    }

    [Fact]
    public void Lane_change_markings_flow_into_boundaries()
    {
        var b = new OsmBuilder()
            .Node(1, -200, 0).Node(2, 200, 0)
            .Way(10, [1, 2], ("highway", "primary"), ("oneway", "yes"), ("lanes", "2"), ("change:lanes", "not_right|no"));
        var net = NetworkCompiler.Compile(b.Build(), b.Area());

        var link = Assert.Single(net.Links);
        var boundary = Assert.Single(link.Boundaries);
        Assert.False(boundary.AllowLeft);
        Assert.False(boundary.AllowRight);
        Assert.Equal(LaneMarking.Solid, boundary.Marking);
    }

    [Fact]
    public void Restricted_ways_are_skipped_or_flagged()
    {
        var b = new OsmBuilder()
            .Node(1, -200, 0).Node(2, 0, 0).Node(3, 200, 0).Node(4, 0, 200)
            .Way(10, [1, 2], ("highway", "residential"), ("motor_vehicle", "no"))
            .Way(11, [2, 3], ("highway", "residential"), ("access", "destination"), ("bus:lanes:forward", "designated"))
            .Way(12, [2, 4], ("highway", "footway"));
        var net = NetworkCompiler.Compile(b.Build(), b.Area());

        Assert.DoesNotContain(net.Links, l => l.OsmWayId is 10 or 12);
        var forward = net.Links.Single(l => l.OsmWayId == 11 && l.Geometry[0].X < l.Geometry[^1].X);
        Assert.False(forward.ThroughTraffic);
        Assert.Equal(VehicleClasses.Bus, forward.Lanes[0].Allowed);
    }

    [Fact]
    public void Turns_into_a_road_branching_off_at_an_acute_angle_go_forward()
    {
        // #123: Krems, Wiener Strasse: a 3-lane approach and a ramp leaving ~48 degrees from it.
        var b = new OsmBuilder()
            .Node(1, 200, 100).Node(2, 0, 0, ("highway", "traffic_signals")).Node(3, 50, 190).Node(4, -200, 0).Node(5, 0, -200)
            .Way(10, [1, 2], ("highway", "primary"), ("oneway", "yes"), ("lanes", "3"))
            .Way(11, [2, 3], ("highway", "primary_link"), ("oneway", "yes"), ("lanes", "1"))
            .Way(12, [2, 4], ("highway", "primary"), ("oneway", "yes"), ("lanes", "1"))
            .Way(13, [5, 2], ("highway", "primary"), ("oneway", "yes"), ("lanes", "1"));
        var net = NetworkCompiler.Compile(b.Build(), b.Area());

        var approach = net.Links.Single(l => l.OsmWayId == 10);
        var ramp = net.Links.Single(l => l.OsmWayId == 11);
        var turn = net.Connectors.Single(c => c.FromLink == approach.Id && c.ToLink == ramp.Id && c.FromLane == 0);
        var start = turn.Geometry[0];
        var end = turn.Geometry[^1];
        var dir = new Vec3(50, 190).PlanarNormalized();
        Assert.True(((end.X - start.X) * dir.X) + ((end.Y - start.Y) * dir.Y) > 0, $"turn heads back: {start} -> {end}");
    }

    [Fact]
    public void No_turning_back_where_the_road_goes_on()
    {
        // #123: B3 in Krems; a two-way road splitting into two one-way carriageways.
        var b = new OsmBuilder()
            .Node(1, -200, 0).Node(2, 0, 0).Node(3, 200, 8).Node(4, 200, -8).Node(5, 0, -200)
            .Way(10, [1, 2], ("highway", "trunk"))
            .Way(11, [2, 3], ("highway", "trunk"), ("oneway", "yes"))
            .Way(12, [4, 2], ("highway", "trunk"), ("oneway", "yes"))
            .Way(13, [5, 2], ("highway", "residential"));
        var net = NetworkCompiler.Compile(b.Build(), b.Area());

        var junction = net.Nodes.Single(n => n.OsmId == 2);
        Assert.DoesNotContain(net.Connectors, c => c.NodeId == junction.Id && c.Turn == Turn.Reverse);
    }

    [Fact]
    public void Short_dead_end_stubs_of_minor_roads_are_dropped()
    {
        // #127: Krems n2184: a 5 m service stub (driveway entrance) made a junction leading nowhere.
        var b = new OsmBuilder()
            .Node(1, -200, 0).Node(2, 0, 0).Node(3, 200, 0).Node(4, 0, -5).Node(5, 100, 0).Node(6, 100, -80)
            .Way(10, [1, 2, 5, 3], ("highway", "primary"))
            .Way(11, [2, 4], ("highway", "service"))
            .Way(12, [5, 6], ("highway", "residential"));
        var net = NetworkCompiler.Compile(b.Build(), b.Area());

        Assert.DoesNotContain(net.Links, l => l.OsmWayId == 11);
        Assert.DoesNotContain(net.Nodes, n => n.OsmId == 4);
        Assert.Equal(NodeControl.None, net.Nodes.Single(n => n.OsmId == 2).Control);
        Assert.Contains(net.Links, l => l.OsmWayId == 12); // an 80 m cul-de-sac stays
    }

    [Theory]
    [InlineData(RoadSelection.All, true)]
    [InlineData(RoadSelection.Motorways, false)]
    public void Road_selection_keeps_motorways_and_ramps_and_cuts_the_rest(RoadSelection roads, bool local)
    {
        // #131: a motorway with an exit ramp into the local network.
        var b = new OsmBuilder()
            .Node(1, -300, 0).Node(2, 0, 0).Node(3, 300, 0).Node(4, 150, -60).Node(5, 150, -260).Node(6, 400, -60)
            .Way(10, [1, 2, 3], ("highway", "motorway"), ("oneway", "yes"))
            .Way(11, [2, 4], ("highway", "motorway_link"), ("oneway", "yes"))
            .Way(12, [5, 4, 6], ("highway", "residential"));
        var net = NetworkCompiler.Compile(b.Build(), b.Area(), new CompilerOptions { Roads = roads });

        Assert.Equal(local, net.Links.Any(l => l.OsmWayId == 12));
        Assert.Contains(net.Links, l => l.OsmWayId == 11);
        var rampEnd = net.Nodes.Single(n => n.OsmId == 4);
        Assert.Equal(local ? NodeControl.Priority : NodeControl.Boundary, rampEnd.Control);
        // The ramp end is an exit, no turning point.
        Assert.DoesNotContain(net.Connectors, c => c.NodeId == rampEnd.Id && c.Turn == Turn.Reverse);
    }

    [Fact]
    public void Bus_lanes_mapped_with_access_no_and_bus_yes_carry_buses_and_cars_keep_a_way_on()
    {
        // #133: Graz, Volksgartenstrasse: access:lanes=yes|no + bus:lanes=|yes (right lane: buses only).
        var b = new OsmBuilder()
            .Node(1, -200, 0).Node(2, 0, 0).Node(3, 200, 0)
            .Way(10, [1, 2], ("highway", "secondary"), ("oneway", "yes"), ("lanes", "2"))
            .Way(11, [2, 3], ("highway", "secondary"), ("oneway", "yes"), ("lanes", "2"), ("access:lanes", "yes|no"), ("bus:lanes", "|yes"));
        var net = NetworkCompiler.Compile(b.Build(), b.Area());

        var bus = net.Links.Single(l => l.OsmWayId == 11);
        Assert.Equal(VehicleClasses.Bus, bus.Lanes[0].Allowed);
        Assert.True((bus.Lanes[1].Allowed & VehicleClasses.Car) != 0);
        // Cars in the right lane before it can still go on (into the left lane).
        var approach = net.Links.Single(l => l.OsmWayId == 10);
        var fromRight = net.Connectors.Where(c => c.FromLink == approach.Id && c.FromLane == 0).Select(c => c.ToLane).Order();
        Assert.Equal([0, 1], fromRight);
    }

    [Fact]
    public void Unmarked_lanes_between_through_lanes_keep_their_order_at_a_motorway_exit()
    {
        // #134: A23 Vienna: five lanes "through|none|none|through|slight_right" fork into the four-lane
        // motorway and an exit ramp.
        var b = new OsmBuilder()
            .Node(1, -300, 0).Node(2, 0, 0).Node(3, 300, 20).Node(4, 300, -60)
            .Way(10, [1, 2], ("highway", "motorway"), ("oneway", "yes"), ("lanes", "5"), ("turn:lanes", "through|none|none|through|slight_right"))
            .Way(11, [2, 3], ("highway", "motorway"), ("oneway", "yes"), ("lanes", "4"))
            .Way(12, [2, 4], ("highway", "motorway_link"), ("oneway", "yes"), ("lanes", "1"));
        var net = NetworkCompiler.Compile(b.Build(), b.Area());

        var approach = net.Links.Single(l => l.OsmWayId == 10);
        var main = net.Links.Single(l => l.OsmWayId == 11);
        var ramp = net.Links.Single(l => l.OsmWayId == 12);
        var toMain = net.Connectors.Where(c => c.FromLink == approach.Id && c.ToLink == main.Id).Select(c => (c.FromLane, c.ToLane)).Order();
        Assert.Equal([(1, 0), (2, 1), (3, 2), (4, 3)], toMain);
        Assert.Equal([0], net.Connectors.Where(c => c.FromLink == approach.Id && c.ToLink == ramp.Id).Select(c => c.FromLane));
    }

    [Fact]
    public void An_exit_ramp_leaves_from_the_right_edge_and_the_motorway_keeps_its_lanes_in_place()
    {
        // #146: A1 St. Poelten Sued: OSM ways are centrelines, so the ramp started in the middle of the
        // four lanes and the three lanes going on jumped half a lane to the right.
        var b = new OsmBuilder()
            .Node(1, -300, 0).Node(2, 0, 0).Node(3, 300, 0).Node(4, 300, -30)
            .Way(10, [1, 2], ("highway", "motorway"), ("oneway", "yes"), ("lanes", "4"))
            .Way(11, [2, 3], ("highway", "motorway"), ("oneway", "yes"), ("lanes", "3"))
            .Way(12, [2, 4], ("highway", "motorway_link"), ("oneway", "yes"), ("lanes", "1"));
        var net = NetworkCompiler.Compile(b.Build(), b.Area());

        var approach = net.Links.Single(l => l.OsmWayId == 10);
        var main = net.Links.Single(l => l.OsmWayId == 11);
        var ramp = net.Links.Single(l => l.OsmWayId == 12);
        double EndY(Link l, int lane) => l.Lanes[lane].Geometry[^1].Y;
        double StartY(Link l, int lane) => l.Lanes[lane].Geometry[0].Y;
        // The lanes going on start where lanes 1..3 of the approach end.
        for (var k = 0; k < 3; k++)
        {
            Assert.InRange(StartY(main, k), EndY(approach, k + 1) - 0.3, EndY(approach, k + 1) + 0.3);
        }

        // The ramp starts next to the rightmost lane, not in the middle of the carriageway.
        Assert.InRange(StartY(ramp, 0), EndY(approach, 0) - 1.2, EndY(approach, 0) + 0.3);
        // Far from the fork every road is back on its OSM centreline.
        Assert.InRange(main.Geometry[^1].Y, -0.01, 0.01);
    }

    [Fact]
    public void An_on_ramp_joins_at_the_right_edge()
    {
        var b = new OsmBuilder()
            .Node(1, -300, 0).Node(5, -300, -30).Node(2, 0, 0).Node(3, 300, 0)
            .Way(10, [1, 2], ("highway", "motorway"), ("oneway", "yes"), ("lanes", "3"))
            .Way(12, [5, 2], ("highway", "motorway_link"), ("oneway", "yes"), ("lanes", "1"))
            .Way(11, [2, 3], ("highway", "motorway"), ("oneway", "yes"), ("lanes", "4"));
        var net = NetworkCompiler.Compile(b.Build(), b.Area());

        var main = net.Links.Single(l => l.OsmWayId == 10);
        var ramp = net.Links.Single(l => l.OsmWayId == 12);
        var after = net.Links.Single(l => l.OsmWayId == 11);
        for (var k = 0; k < 3; k++)
        {
            Assert.InRange(main.Lanes[k].Geometry[^1].Y, after.Lanes[k + 1].Geometry[0].Y - 0.3, after.Lanes[k + 1].Geometry[0].Y + 0.3);
        }

        Assert.InRange(ramp.Lanes[0].Geometry[^1].Y, after.Lanes[0].Geometry[0].Y - 1.2, after.Lanes[0].Geometry[0].Y + 0.3);
    }

    [Fact]
    public void An_on_ramp_with_a_very_short_last_piece_joins_without_a_kink()
    {
        // #158: S33 at Herzogenburg: the ramp's last piece before the merge is 2.2 m long; shifted to the
        // right edge within it, the lane jumped sideways. The shift starts on the ramp piece before.
        var b = new OsmBuilder()
            .Node(1, -300, 0).Node(2, 0, 0).Node(3, 300, 0)
            .Node(5, -300, -8).Node(6, -3, -0.3)
            .Way(10, [1, 2], ("highway", "motorway"), ("oneway", "yes"), ("lanes", "2"))
            .Way(12, [5, 6], ("highway", "motorway_link"), ("oneway", "yes"), ("lanes", "1"))
            .Way(13, [6, 2], ("highway", "motorway_link"), ("oneway", "yes"), ("lanes", "1"))
            .Way(11, [2, 3], ("highway", "motorway"), ("oneway", "yes"), ("lanes", "2"));
        var net = NetworkCompiler.Compile(b.Build(), b.Area());

        var last = net.Links.Single(l => l.OsmWayId == 13).Lanes[0].Geometry;
        var before = net.Links.Single(l => l.OsmWayId == 12).Lanes[0].Geometry;
        // No sideways jump within the short piece, and the pieces still meet.
        Assert.InRange(Math.Abs(last[0].Y - last[^1].Y), 0, 0.6);
        Assert.InRange((before[^1] - last[0]).PlanarLength, 0, 0.6);
    }

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public void Krems_bridge_ramp_stays_on_its_original_side_after_lateral_alignment(bool exit)
    {
        // B37: both arms are very short, so easing the lateral shift can invert the
        // order of their first ten metres of tangents even though the ramp is on the right.
        var b = new OsmBuilder()
            .Node(1, 0, -100).Node(2, 0, 0).Node(3, 0.7, 28).Node(4, 2, 130)
            .Node(5, 6.6, 27.6).Node(6, 12, 58);
        void Arm(long id, long from, long to, string road, string lanes, bool bridge)
        {
            b.Way(id, exit ? [from, to] : [to, from], ("highway", road), ("oneway", "yes"),
                ("lanes", lanes), ("bridge", bridge ? "yes" : "no"), ("layer", bridge ? "1" : "0"));
        }

        Arm(10, 1, 2, "primary", "3", true);
        Arm(11, 2, 3, "primary", "2", true);
        Arm(12, 3, 4, "primary", "2", false);
        Arm(13, 2, 5, "trunk_link", "1", true);
        Arm(14, 5, 6, "trunk_link", "1", false);
        var terrain = new TerrainGrid(-200, -200, 400, 2, 2, [0, 0, 0, 0]);
        var net = NetworkCompiler.Compile(b.Build(), b.Area(), new CompilerOptions { Terrain = terrain });
        var main = net.Links.Single(l => l.OsmWayId == 11);
        var ramp = net.Links.Single(l => l.OsmWayId == 13);
        var continuation = net.Links.Single(l => l.OsmWayId == 14);
        var clearance = (main.TotalWidth + ramp.TotalWidth) / 2;
        foreach (var point in ramp.Geometry)
        {
            var x = main.Geometry.MinBy(q => Math.Abs(q.Y - point.Y)).X;
            Assert.True(point.X - x >= clearance - 0.3, $"Ramp crossed the main road at {point} (main x={x})");
        }

        var joint = exit ? ramp.Geometry[^1] : ramp.Geometry[0];
        Assert.InRange((joint - (exit ? continuation.Geometry[0] : continuation.Geometry[^1])).PlanarLength, 0, 0.05);
    }

    [Fact]
    public void Exit_ramp_and_main_carriageway_never_overlap_even_when_osm_centrelines_stay_close()
    {
        // Krems B37 fork pattern (~24 m branches) plus crooked OSM ramp bowing back toward the main lane:
        // neither the taper nor crooked OSM geometry may render the ramp inside the adjacent lane.
        var b = new OsmBuilder()
            .Node(1, 0, -200).Node(2, 0, -118).Node(3, 1, -90).Node(4, 2, 100)
            .Node(5, 3, -104).Node(6, 5.8, -90).Node(7, 15, -40)
            .Way(10, [1, 2], ("highway", "primary"), ("oneway", "yes"), ("lanes", "3"))
            .Way(11, [2, 3], ("highway", "primary"), ("oneway", "yes"), ("lanes", "2"))
            .Way(12, [3, 4], ("highway", "primary"), ("oneway", "yes"), ("lanes", "2"))
            .Way(13, [2, 5, 6], ("highway", "trunk_link"), ("oneway", "yes"), ("lanes", "1"))
            .Way(14, [6, 7], ("highway", "trunk_link"), ("oneway", "yes"), ("lanes", "1"));
        var net = NetworkCompiler.Compile(b.Build(), b.Area());

        var main = net.Links.Single(l => l.OsmWayId == 11);
        var ramp = net.Links.Single(l => l.OsmWayId == 13);
        var minClearance = (main.TotalWidth + ramp.TotalWidth) / 2.0;

        foreach (var p in ramp.Geometry)
        {
            var dist = Enumerable.Range(1, main.Geometry.Count - 1)
                .Select(i => PointToSegmentDistance(p, main.Geometry[i - 1], main.Geometry[i]))
                .Min();
            Assert.True(dist >= minClearance - 0.05, $"ramp point ({p.X:F2}, {p.Y:F2}) overlaps main carriageway (dist={dist:F2}m < {minClearance:F2}m)");
        }

        // The ramp stays connected cleanly to its continuation piece.
        var cont = net.Links.Single(l => l.OsmWayId == 14);
        Assert.InRange((ramp.Geometry[^1] - cont.Geometry[0]).PlanarLength, 0, 0.2);

        static double PointToSegmentDistance(Vec3 p, Vec3 a, Vec3 b)
        {
            var ab = b - a;
            var lenSq = (ab.X * ab.X) + (ab.Y * ab.Y);
            var t = lenSq < 1e-12 ? 0 : Math.Clamp((((p.X - a.X) * ab.X) + ((p.Y - a.Y) * ab.Y)) / lenSq, 0, 1);
            return (p - (a + (ab * t))).PlanarLength;
        }
    }

    [Fact]
    public void Lanes_of_a_three_way_motorway_fork_follow_their_arrows_in_order()
    {
        // #134: A23 Vienna, Knoten Prater: "none|none|through|slight_right|right" splits into the motorway
        // (left), an exit (middle) and another exit (right).
        var b = new OsmBuilder()
            .Node(1, -300, 0).Node(2, 0, 0).Node(3, 300, 30).Node(4, 300, -10).Node(5, 300, -55)
            .Way(10, [1, 2], ("highway", "motorway"), ("oneway", "yes"), ("lanes", "5"), ("turn:lanes", "none|none|through|slight_right|right"))
            .Way(11, [2, 3], ("highway", "motorway"), ("oneway", "yes"), ("lanes", "3"))
            .Way(12, [2, 4], ("highway", "motorway_link"), ("oneway", "yes"), ("lanes", "1"))
            .Way(13, [2, 5], ("highway", "motorway_link"), ("oneway", "yes"), ("lanes", "1"));
        var net = NetworkCompiler.Compile(b.Build(), b.Area());

        var approach = net.Links.Single(l => l.OsmWayId == 10);
        int[] From(long way) => net.Connectors.Where(c => c.FromLink == approach.Id && c.ToLink == net.Links.Single(l => l.OsmWayId == way).Id)
            .Select(c => c.FromLane).Distinct().Order().ToArray();
        Assert.Equal([2, 3, 4], From(11));
        Assert.Equal([1], From(12));
        Assert.Equal([0], From(13));
    }

    [Fact]
    public void The_through_lane_stays_on_the_left_branch_of_a_two_way_fork()
    {
        // #134: A23 Vienna: "slight_left|through|slight_right" splits into a two-lane ramp (left) and an exit.
        var b = new OsmBuilder()
            .Node(1, -300, 0).Node(2, 0, 0).Node(3, 300, 25).Node(4, 300, -40)
            .Way(10, [1, 2], ("highway", "motorway_link"), ("oneway", "yes"), ("lanes", "3"), ("turn:lanes", "slight_left|through|slight_right"))
            .Way(11, [2, 3], ("highway", "motorway_link"), ("oneway", "yes"), ("lanes", "2"))
            .Way(12, [2, 4], ("highway", "motorway_link"), ("oneway", "yes"), ("lanes", "1"));
        var net = NetworkCompiler.Compile(b.Build(), b.Area());

        var approach = net.Links.Single(l => l.OsmWayId == 10);
        var left = net.Links.Single(l => l.OsmWayId == 11);
        var pairs = net.Connectors.Where(c => c.FromLink == approach.Id && c.ToLink == left.Id).Select(c => (c.FromLane, c.ToLane)).Order();
        Assert.Equal([(1, 0), (2, 1)], pairs);
        Assert.Equal([0], net.Connectors.Where(c => c.FromLink == approach.Id && c.ToLink != left.Id).Select(c => c.FromLane));
    }

    [Fact]
    public void A_lane_given_only_to_a_bus_link_keeps_a_way_on_for_cars()
    {
        // #150: Zurich, Quaibruecke: two unmarked lanes split into the two-lane bridge road going on (slightly
        // right) and a bus-only link (slightly left); the left lane got only the bus link and its cars were lost.
        var b = new OsmBuilder()
            .Node(1, -117, -30).Node(2, 0, 0).Node(3, 300, -56).Node(4, 138, 76)
            .Way(10, [1, 2], ("highway", "secondary"), ("oneway", "yes"), ("lanes", "2"))
            .Way(11, [2, 3], ("highway", "secondary"), ("oneway", "yes"), ("lanes", "2"))
            .Way(12, [2, 4], ("highway", "service"), ("oneway", "yes"), ("access", "no"), ("psv", "yes"));
        var net = NetworkCompiler.Compile(b.Build(), b.Area());

        var approach = net.Links.Single(l => l.OsmWayId == 10);
        foreach (var lane in approach.Lanes)
        {
            var carTargets = net.Connectors
                .Where(c => c.FromLink == approach.Id && c.FromLane == lane.Index)
                .Select(c => net.Links.Single(l => l.Id == c.ToLink).Lanes[c.ToLane])
                .Where(t => (t.Allowed & VehicleClasses.Car) != 0);
            Assert.NotEmpty(carTargets);
        }
    }

    [Fact]
    public void A_road_ending_exactly_on_the_area_edge_where_osm_continues_is_a_boundary()
    {
        // #155: Prague, Wilsonova: the node where the road continues lies exactly on the area edge; the
        // ways going on were clipped to nothing and the main road became a dead end without a boundary.
        var b = new OsmBuilder()
            .Node(1, -200, 0).Node(2, 300, 0).Node(3, 500, 0).Node(4, 450, 80)
            .Way(10, [1, 2], ("highway", "primary"), ("oneway", "yes"))
            .Way(11, [2, 3], ("highway", "primary"), ("oneway", "yes"))
            .Way(12, [2, 4], ("highway", "primary_link"), ("oneway", "yes"));
        var net = NetworkCompiler.Compile(b.Build(), b.Area(300));

        var end = net.Links.Single(l => l.OsmWayId == 10).To;
        Assert.Equal(NodeControl.Boundary, net.Nodes.Single(n => n.Id == end).Control);
    }

    [Fact]
    public void A_real_dead_end_stays_a_dead_end()
    {
        var b = new OsmBuilder()
            .Node(1, -200, 0).Node(2, 100, 0)
            .Way(10, [1, 2], ("highway", "residential"));
        var net = NetworkCompiler.Compile(b.Build(), b.Area(300));

        Assert.NotEqual(NodeControl.Boundary, net.Nodes.Single(n => n.OsmId == 2).Control);
    }

    [Theory]
    [InlineData(null, false)] // nothing below in the imported network: flat
    [InlineData("0", true)] // a road at ground level below: raised
    [InlineData("-1", false)] // the road below is a tunnel: the bridge stays flat
    public void Bridges_are_raised_only_over_roads_at_ground_level(string? belowLayer, bool raised)
    {
        // #157: A1 at St. Poelten with motorways only: every bridge rose 6 m over nothing and back.
        var b = new OsmBuilder()
            .Node(1, -200, 0).Node(2, -40, 0).Node(3, 40, 0).Node(4, 200, 0)
            .Way(10, [1, 2], ("highway", "motorway"), ("oneway", "yes"))
            .Way(11, [2, 3], ("highway", "motorway"), ("oneway", "yes"), ("bridge", "yes"), ("layer", "1"))
            .Way(12, [3, 4], ("highway", "motorway"), ("oneway", "yes"));
        if (belowLayer is { } layer)
        {
            b.Node(5, 0, -150).Node(6, 0, 150)
                .Way(20, [5, 6], ("highway", "residential"), ("layer", layer), ("tunnel", layer == "-1" ? "yes" : "no"));
        }

        var net = NetworkCompiler.Compile(b.Build(), b.Area());

        var bridge = net.Links.Single(l => l.OsmWayId == 11);
        Assert.Equal(raised, bridge.Geometry.Max(p => p.Z) > 3);
        Assert.Equal(Structure.Bridge, bridge.Structure);
    }

    [Fact]
    public void Dead_end_allows_turning_around()
    {
        var b = new OsmBuilder()
            .Node(1, -200, 0).Node(2, 0, 0).Node(3, 100, 0)
            .Node(4, 0, 100)
            .Way(10, [1, 2], ("highway", "residential"))
            .Way(11, [2, 3], ("highway", "residential"))
            .Way(12, [2, 4], ("highway", "residential"));
        var net = NetworkCompiler.Compile(b.Build(), b.Area());
        var deadEnd = net.Nodes.Single(n => n.OsmId == 3);

        var uTurn = Assert.Single(net.Connectors, c => c.NodeId == deadEnd.Id);
        Assert.Equal(Turn.Reverse, uTurn.Turn);
    }

    [Fact]
    public void Motorway_on_ramp_merges_into_the_rightmost_lane()
    {
        var b = new OsmBuilder()
            .Node(1, -250, 0).Node(2, 0, 0).Node(3, 250, 0).Node(4, -200, -60)
            .Way(10, [1, 2], ("highway", "motorway"), ("lanes", "2"))
            .Way(11, [2, 3], ("highway", "motorway"), ("lanes", "3"))
            .Way(12, [4, 2], ("highway", "motorway_link"), ("oneway", "yes"));
        var net = NetworkCompiler.Compile(b.Build(), b.Area());
        var main = net.Links.Single(l => l.OsmWayId == 10);
        var ramp = net.Links.Single(l => l.OsmWayId == 12);

        Assert.Equal([(0, 1), (1, 2)], net.Connectors.Where(c => c.FromLink == main.Id).Select(c => (c.FromLane, c.ToLane)).Order());
        var rampConnector = Assert.Single(net.Connectors, c => c.FromLink == ramp.Id);
        Assert.Equal(0, rampConnector.ToLane);
        Assert.Equal(ConnectorPriority.Minor, rampConnector.Priority);
    }

    [Fact]
    public void Compilation_is_deterministic()
    {
        var (a, _) = Cross();
        var (b, _) = Cross();

        Assert.Equal(a.Links.Select(l => (l.Id, l.From, l.To, l.Length)), b.Links.Select(l => (l.Id, l.From, l.To, l.Length)));
        Assert.Equal(a.Connectors.Select(c => (c.Id, c.FromLink, c.ToLink, string.Join(',', c.Conflicts))), b.Connectors.Select(c => (c.Id, c.FromLink, c.ToLink, string.Join(',', c.Conflicts))));
    }

    [Fact]
    public void Straight_one_way_streets_crossing_each_other_conflict()
    {
        var b = new OsmBuilder()
            .Node(1, -200, 0).Node(2, 0, 0).Node(3, 200, 0).Node(4, 0, 200).Node(5, 0, -200)
            .Way(10, [1, 2, 3], ("highway", "residential"), ("oneway", "yes"), ("lanes", "1"))
            .Way(11, [4, 2, 5], ("highway", "residential"), ("oneway", "yes"), ("lanes", "1"));

        var net = NetworkCompiler.Compile(b.Build(), b.Area());

        Connector Through(long way) => net.Connectors.Single(c => c.Turn == Turn.Through && net.Links.Single(l => l.Id == c.FromLink).OsmWayId == way
            && net.Links.Single(l => l.Id == c.ToLink).OsmWayId == way);
        Assert.Contains(Through(11).Id, Through(10).Conflicts);
        Assert.Contains(Through(10).Id, Through(11).Conflicts);
    }

    [Fact]
    public void A_road_ending_at_a_closed_road_is_a_dead_end_not_an_entry()
    {
        var b = new OsmBuilder()
            .Node(1, -200, 0).Node(2, -50, 0).Node(3, 50, 0).Node(4, 200, 0)
            .Way(10, [1, 2], ("highway", "residential"))
            .Way(11, [2, 3], ("highway", "residential"), ("motor_vehicle", "no"))
            .Way(12, [3, 4], ("highway", "residential"));

        var net = NetworkCompiler.Compile(b.Build(), b.Area());

        foreach (var node in net.Nodes.Where(n => n.OsmId is 2 or 3))
        {
            Assert.Equal(NodeControl.None, node.Control);
            Assert.Contains(net.Connectors, c => c.NodeId == node.Id);
        }
    }

    [Fact]
    public void A_stop_sign_where_two_ways_join_applies_to_the_junction_ahead()
    {
        var b = new OsmBuilder()
            .Node(1, -200, 0).Node(2, 0, 0).Node(3, 200, 0).Node(4, 0, -200).Node(6, 0, -10, ("highway", "stop"))
            .Way(10, [1, 2, 3], ("highway", "residential"))
            .Way(11, [4, 6], ("highway", "residential"))
            .Way(12, [6, 2], ("highway", "residential"));

        var net = NetworkCompiler.Compile(b.Build(), b.Area());

        var junction = net.Nodes.Single(n => n.OsmId == 2);
        Assert.Equal(NodeControl.Priority, junction.Control);
        Assert.Equal(EndSign.Stop, net.Links.Single(l => l.To == junction.Id && l.OsmWayId == 12).EndSign);
        Assert.Equal(0, net.IgnoredSigns);
    }

    [Fact]
    public void Turn_pocket_on_a_two_way_road_only_widens_the_affected_direction()
    {
        var b = new OsmBuilder()
            .Node(1, -100, 0).Node(2, 0, 0).Node(3, 100, 0)
            .Way(10, [1, 2], ("highway", "primary"), ("lanes", "2"))
            .Way(11, [2, 3], ("highway", "primary"), ("lanes", "3"), ("lanes:forward", "2"), ("lanes:backward", "1"));
        var net = NetworkCompiler.Compile(b.Build(), b.Area());
        var joint = net.Nodes.Single(n => n.OsmId == 2);
        var incoming = net.Links.Single(l => l.OsmWayId == 10 && l.To == joint.Id);
        var reverse = net.Links.Single(l => l.OsmWayId == 10 && l.From == joint.Id);
        Assert.True(incoming.Geometry[^1].X < joint.Position.X - 9);
        Assert.Equal(joint.Position.X, reverse.Geometry[0].X, 3);
    }

    [Fact]
    public void Curved_two_to_four_lane_widening_reserves_forward_space_for_every_movement()
    {
        var b = new OsmBuilder()
            .Node(1, -100, 0).Node(2, 0, 0).Node(3, 100, 5)
            .Way(10, [1, 2], ("highway", "primary"), ("oneway", "yes"), ("lanes", "2"))
            .Way(11, [2, 3], ("highway", "primary"), ("oneway", "yes"), ("lanes", "4"));
        var net = NetworkCompiler.Compile(b.Build(), b.Area());
        var turns = net.Connectors.Where(c => c.NodeId == net.Nodes.Single(n => n.OsmId == 2).Id).ToList();
        Assert.Equal(4, turns.Select(c => c.ToLane).Distinct().Count());
        foreach (var turn in turns)
        {
            Assert.True(turn.Geometry[^1].X - turn.Geometry[0].X > 9);
            Assert.All(turn.Geometry.Zip(turn.Geometry.Skip(1)), pair => Assert.True(pair.Second.X > pair.First.X));
        }
    }

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public void Shared_lane_ramp_gets_a_forward_transition_for_both_merge_and_exit(bool merge)
    {
        var b = new OsmBuilder()
            .Node(1, -150, 0).Node(2, 0, 0).Node(3, 150, 0).Node(4, merge ? -100 : 100, -12)
            .Way(10, [1, 2], ("highway", "motorway"), ("lanes", "2"))
            .Way(11, [2, 3], ("highway", "motorway"), ("lanes", "2"))
            .Way(12, merge ? [4, 2] : [2, 4], ("highway", "motorway_link"), ("oneway", "yes"));
        var net = NetworkCompiler.Compile(b.Build(), b.Area());
        var ramp = net.Links.Single(l => l.OsmWayId == 12);
        var turns = net.Connectors.Where(c => c.FromLink == ramp.Id || c.ToLink == ramp.Id).ToList();
        Assert.NotEmpty(turns);
        Assert.All(turns, c => Assert.True(c.Geometry[^1].X - c.Geometry[0].X > 8));
    }

    [Fact]
    public void One_way_lane_count_transition_aligns_continuing_lanes_and_avoids_backwards_connector_loops()
    {
        var b = new OsmBuilder()
            .Node(1, -200, 0).Node(2, 0, 0).Node(3, 200, 0)
            .Way(10, [1, 2], ("highway", "motorway"), ("oneway", "yes"), ("lanes", "4"))
            .Way(11, [2, 3], ("highway", "motorway"), ("oneway", "yes"), ("lanes", "3"));

        var net = NetworkCompiler.Compile(b.Build(), b.Area());

        var wide = net.Links.Single(l => l.OsmWayId == 10);
        var narrow = net.Links.Single(l => l.OsmWayId == 11);
        var joint = net.Nodes.Single(n => n.OsmId == 2);
        var conns = net.Connectors.Where(c => c.NodeId == joint.Id).ToList();

        // Continuing lanes 0->0, 1->1, 2->2 meet with zero sideways jump at the joint.
        foreach (var lane in new[] { 0, 1, 2 })
        {
            var fromEnd = wide.Lanes[lane].Geometry[^1];
            var toStart = narrow.Lanes[lane].Geometry[0];
            Assert.InRange(toStart.X - fromEnd.X, 9.9, 10.1);
            Assert.InRange(Math.Abs(toStart.Y - fromEnd.Y), 0, 0.05);
            var path = conns.Single(c => c.FromLane == lane && c.ToLane == lane).Geometry;
            Assert.Equal(fromEnd, path[0]);
            Assert.Equal(toStart, path[^1]);
        }

        // No connector at the transition produces a backwards-looping Bezier curve.
        foreach (var c in conns)
        {
            Assert.True(c.Geometry.Count > 2);
            for (var i = 0; i < c.Geometry.Count - 1; i++)
            {
                var dx = c.Geometry[i + 1].X - c.Geometry[i].X;
                Assert.True(dx >= -0.1, $"connector {c.Id} reversed backwards by {dx:F3} m");
            }
        }
    }

    [Fact]
    public void Multi_lane_right_turn_ramp_feeds_all_outgoing_lanes_from_single_right_turn_approach_lane()
    {
        // Wien Demo Matzleinsdorfer Platz pattern (l848 -> l196 + l693):
        // A 3-lane approach (through|through|right) splits into a 2-lane through carriageway and a
        // 2-lane right-turn ramp. Both lanes of the 2-lane ramp must receive incoming connectors
        // instead of leaving the inner ramp lane orphaned.
        var b = new OsmBuilder()
            .Node(1, 0, -120).Node(2, 0, 0).Node(3, 0, 120).Node(4, 90, 45)
            .Way(10, [1, 2], ("highway", "primary"), ("oneway", "yes"), ("lanes", "3"), ("turn:lanes", "through|through|right"))
            .Way(11, [2, 3], ("highway", "primary"), ("oneway", "yes"), ("lanes", "2"))
            .Way(12, [2, 4], ("highway", "primary_link"), ("oneway", "yes"), ("lanes", "2"));

        var net = NetworkCompiler.Compile(b.Build(), b.Area());

        var approach = net.Links.Single(l => l.OsmWayId == 10);
        var through = net.Links.Single(l => l.OsmWayId == 11);
        var ramp = net.Links.Single(l => l.OsmWayId == 12);

        var rampConns = net.Connectors
            .Where(c => c.FromLink == approach.Id && c.ToLink == ramp.Id)
            .Select(c => (c.FromLane, c.ToLane))
            .Order()
            .ToArray();
        Assert.Equal([(0, 0), (0, 1)], rampConns);

        var throughConns = net.Connectors
            .Where(c => c.FromLink == approach.Id && c.ToLink == through.Id)
            .Select(c => (c.FromLane, c.ToLane))
            .Order()
            .ToArray();
        Assert.Equal([(1, 0), (2, 1)], throughConns);
    }
}
