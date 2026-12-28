using Microsoft.EntityFrameworkCore;
using TrafficSim.Application.Networks;
using TrafficSim.Domain.Geo;
using TrafficSim.Domain.Network.Compilation;
using TrafficSim.Infrastructure.Persistence;

namespace TrafficSim.Infrastructure.Tests;

public class EfNetworkBaselineStoreTests(PostGisFixture db)
{
    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    [Fact]
    public async Task Replacement_is_atomic_and_excludes_the_original_from_reuse()
    {
        db.RequireDatabase();
        var area = new BoundingBox(47.2, 15.36, 47.21, 15.375);
        var now = DateTimeOffset.UtcNow;
        var old = new NetworkBaselineInfo(Guid.NewGuid(), area, now, "source", now, new PackageStats(1, 2, 3, 4, 5), []);
        var next = old with { Id = Guid.NewGuid(), PreviousId = old.Id };
        await using (var context = db.CreateContext())
        {
            var store = new EfNetworkBaselineStore(context);
            await store.SaveAsync(old, [1], null, Ct);
            await Assert.ThrowsAsync<InvalidOperationException>(() =>
                store.ReplaceAsync(next, [2], [], () => throw new InvalidOperationException("generation failed"), Ct));
        }

        await using var read = db.CreateContext();
        var active = new EfNetworkBaselineStore(read);
        Assert.Null(await active.GetAsync(next.Id, Ct));
        Assert.Contains(await active.ListAsync(100, Ct), item => item.Id == old.Id);
        await active.ReplaceAsync(next, [2], [], () => Task.CompletedTask, Ct);
        var list = await active.ListAsync(100, Ct);
        Assert.DoesNotContain(list, item => item.Id == old.Id);
        Assert.Contains(list, item => item.Id == next.Id && item.PreviousId == old.Id);
        Assert.Equal(next.Id, (await active.GetAsync(old.Id, Ct))!.ReplacedById);
        Assert.Equal(next.Id, (await active.FindRecentAsync(area, null, RoadSelection.All, now.AddMinutes(-1), Ct))!.Id);
        Assert.Equal([1], await active.GetPackageAsync(old.Id, Ct));
    }

    [Fact]
    public async Task Stores_lists_finds_and_serves_packages()
    {
        db.RequireDatabase();
        var area = new BoundingBox(48.2, 16.36, 48.21, 16.375);
        var now = DateTimeOffset.UtcNow;
        var info = new NetworkBaselineInfo(Guid.NewGuid(), area, now, "overpass", now.AddHours(-1), new PackageStats(1, 2, 3, 4, 5), ["© OSM", "Overpass"], ImportVersion: NetworkBaselineInfo.CurrentImportVersion);
        byte[] package = [1, 2, 3];

        await using (var context = db.CreateContext())
        {
            await new EfNetworkBaselineStore(context).SaveAsync(info, package, [9, 9], Ct);
        }

        await using var read = db.CreateContext();
        var store = new EfNetworkBaselineStore(read);
        var loaded = await store.GetAsync(info.Id, Ct);
        Assert.NotNull(loaded);
        Assert.Equal(area, loaded.Area);
        Assert.Equal(info.Stats, loaded.Stats);
        Assert.Equal(info.ImportVersion, loaded.ImportVersion);
        Assert.False(loaded.NeedsReimport);
        Assert.Equal(info.Attribution, loaded.Attribution);
        Assert.Equal(package, await store.GetPackageAsync(info.Id, Ct));
        Assert.Null(await store.GetPackageAsync(Guid.NewGuid(), Ct));
        Assert.Equal([9, 9], await store.GetOsmDataAsync(info.Id, Ct));
        Assert.Null(await store.GetAsync(Guid.NewGuid(), Ct));
        Assert.Contains(await store.ListAsync(10, Ct), i => i.Id == info.Id);
        Assert.Equal(info.Id, (await store.FindRecentAsync(area, null, RoadSelection.All, now.AddMinutes(-1), Ct))?.Id);
        Assert.Null(await store.FindRecentAsync(area, null, RoadSelection.Major, now.AddMinutes(-1), Ct));
        Assert.Null(await store.FindRecentAsync(area, null, RoadSelection.All, now.AddMinutes(1), Ct));
        Assert.Null(await store.FindRecentAsync(new BoundingBox(-40, -40, -39, -39), null, RoadSelection.All, now.AddDays(-1), Ct));

        Assert.True(await store.RenameAsync(info.Id, "Named", Ct));
        Assert.Equal("Named", (await store.GetAsync(info.Id, Ct))!.Name);
        Assert.False(await store.RenameAsync(Guid.NewGuid(), "x", Ct));
        Assert.True(await store.DeleteAsync(info.Id, Ct));
        Assert.False(await store.DeleteAsync(info.Id, Ct));

        var filtered = info with { Id = Guid.NewGuid(), Roads = RoadSelection.Motorways };
        await using (var context = db.CreateContext())
        {
            await new EfNetworkBaselineStore(context).SaveAsync(filtered, package, null, Ct);
        }

        Assert.Equal(RoadSelection.Motorways, (await store.GetAsync(filtered.Id, Ct))!.Roads);
        Assert.Null(await store.FindRecentAsync(area, null, RoadSelection.All, now.AddMinutes(-1), Ct));
        Assert.Equal(filtered.Id, (await store.FindRecentAsync(area, null, RoadSelection.Motorways, now.AddMinutes(-1), Ct))?.Id);
        Assert.True(await store.DeleteAsync(filtered.Id, Ct));

        var polygon = EfNetworkBaselineStore.ToPolygon(area);
        Assert.Equal(4326, polygon.SRID);
        Assert.True(polygon.IsValid);
    }
}
