using TrafficSim.Domain.Network;

namespace TrafficSim.Domain.Tests.Network;

public class PolylineTests
{
    private static readonly IReadOnlyList<Vec3> L = [new(0, 0), new(10, 0), new(10, 10)];

    [Fact]
    public void Length_point_at_and_slice()
    {
        Assert.Equal(20, Polyline.Length(L), 9);
        Assert.Equal(new Vec3(10, 5), Polyline.PointAt(L, 15));
        Assert.Equal(L[0], Polyline.PointAt(L, -1));
        Assert.Equal(L[^1], Polyline.PointAt(L, 99));
        var slice = Polyline.Slice(L, 5, 15);
        Assert.Equal([new Vec3(5, 0), new Vec3(10, 0), new Vec3(10, 5)], slice);
    }

    [Fact]
    public void Offset_moves_to_the_right_with_miter()
    {
        var right = Polyline.Offset(L, 1);

        Assert.Equal(new Vec3(0, -1), right[0]);
        Assert.Equal(11, right[1].X, 9);
        Assert.Equal(-1, right[1].Y, 9);
        Assert.Equal(new Vec3(11, 10), right[2]);
        Assert.Same(L, L);
        Assert.Equal(L, Polyline.Offset(L, 0));
    }

    [Fact]
    public void Directions_angles_and_crossings()
    {
        Assert.Equal(new Vec3(1, 0), Polyline.Direction(L, atEnd: false));
        Assert.Equal(new Vec3(0, 1), Polyline.Direction(L, atEnd: true));
        Assert.Equal(90, Polyline.SignedAngle(new Vec3(1, 0), new Vec3(0, 1)), 9);
        Assert.Equal(-90, Polyline.SignedAngle(new Vec3(1, 0), new Vec3(0, -1)), 9);
        Assert.True(Polyline.Crosses([new(-1, 0), new(1, 0)], [new(0, -1), new(0, 1)]));
        Assert.False(Polyline.Crosses([new(-1, 0), new(1, 0)], [new(-1, 1), new(1, 1)]));
        Assert.False(Polyline.Crosses([new(0, 0), new(1, 0)], [new(1, 0), new(2, 1)]));
    }

    [Fact]
    public void Bezier_connects_endpoints()
    {
        var curve = Polyline.Bezier(new Vec3(0, 0), new Vec3(1, 0), new Vec3(10, 10), new Vec3(0, 1));

        Assert.Equal(9, curve.Count);
        Assert.Equal(new Vec3(0, 0), curve[0]);
        Assert.Equal(10, curve[^1].X, 9);
        Assert.Equal(10, curve[^1].Y, 9);
    }

    [Fact]
    public void Offset_preserves_cut_points_without_reversed_legs_at_either_end()
    {
        Vec3[] path = [new(0, 0), new(0.1, 0), new(10, 10), new(10, 10.1)];
        var lane = Polyline.Offset(path, -2);
        Assert.Equal(new Vec3(0, 2), lane[0]);
        Assert.Equal(new Vec3(8, 10.1), lane[^1]);
        Assert.All(lane.Zip(lane.Skip(1)), pair => Assert.True(pair.Second.X + pair.Second.Y > pair.First.X + pair.First.Y));
    }

    [Fact]
    public void Collapsed_inside_miters_do_not_leave_duplicate_lane_samples()
    {
        // Krems l30: a short segment between two long legs folds on the inside lane.
        Vec3[] path = [new(123.295, -123.490), new(121.299, -123.341), new(121.248, -123.336), new(117.246, -122.814)];
        var lane = Polyline.Offset(path, 1.875);
        Assert.All(lane.Zip(lane.Skip(1)), pair => Assert.True(pair.First.X > pair.Second.X));
        Assert.Equal(3, lane.Count);
    }

    [Fact]
    public void ShiftEnds_collapses_interior_folds_on_tightly_sampled_bends()
    {
        // Matzleinsdorfer Platz l196 pattern: closely spaced vertices on a bend inside the taper
        // would reverse a micro-segment when shifted sideways without fold collapse.
        Vec3[] path =
        [
            new(904.60, -579.80),
            new(902.50, -574.10),
            new(901.95, -571.20),
            new(901.90, -570.95),
            new(899.20, -565.30),
            new(895.80, -557.60),
        ];

        var shifted = Polyline.ShiftEnds(path, start: 2.8, end: 0.0, taper: 20.0);

        Assert.True(shifted.Count >= 2);
        for (var i = 1; i < shifted.Count - 1; i++)
        {
            var prev = (shifted[i] - shifted[i - 1]).PlanarNormalized();
            var next = (shifted[i + 1] - shifted[i]).PlanarNormalized();
            var dot = (prev.X * next.X) + (prev.Y * next.Y);
            Assert.True(dot > 0.2, $"Unexpected fold reversal at vertex {i}: dot={dot:F3}");
        }
    }

    [Fact]
    public void Balanced_turn_tracks_a_quarter_circle()
    {
        var curve = Polyline.Bezier(new Vec3(0, 0), new Vec3(1, 0), new Vec3(10, 10), new Vec3(0, 1));
        Assert.All(curve, p => Assert.InRange((p - new Vec3(0, 10)).PlanarLength, 9.99, 10.01));
    }

    [Fact]
    public void Vector_helpers()
    {
        var v = new Vec3(3, 4, 12);
        Assert.Equal(13, v.Length, 9);
        Assert.Equal(5, v.PlanarLength, 9);
        Assert.Equal(new Vec3(0, 0), new Vec3(0, 0).PlanarNormalized());
        Assert.Equal(new Vec3(4, 6, 12), Vec3.Add(v, new Vec3(1, 2)));
        Assert.Equal(new Vec3(2, 2, 12), Vec3.Subtract(v, new Vec3(1, 2)));
        Assert.Equal(new Vec3(6, 8, 24), Vec3.Multiply(v, 2));
        Assert.Equal(new Vec3(0, -1), new Vec3(1, 0).RightNormal());
    }

    [Fact]
    public void Crossing_at_a_common_inner_vertex_counts_touching_ends_do_not()
    {
        IReadOnlyList<Vec3> a = [new(-10, 0), new(0, 0), new(10, 0)];

        Assert.True(Polyline.Crosses(a, [new(0, -10), new(0, 0), new(0, 10)]));
        Assert.True(Polyline.Crosses(a, [new(0, -10), new(0, 10)]));
        Assert.False(Polyline.Crosses(a, [new(-10, 0), new(-10, 10)]));
        Assert.False(Polyline.Crosses(a, [new(0, 0), new(0, 10)]));
    }
}
