using Microsoft.Extensions.Logging.Abstractions;
using TrafficSim.Application.Networks;
using TrafficSim.Application.Providers;
using TrafficSim.Application.RoadSources;
using TrafficSim.Application.Scenarios;
using TrafficSim.Domain.Editing;
using TrafficSim.Domain.Geo;
using TrafficSim.Domain.Network.Compilation;
using TrafficSim.Domain.Osm;

namespace TrafficSim.Application.Tests.Networks;

public class NetworkImportServiceTests
{
    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    private static readonly BoundingBox Area = new(48.200001, 16.360001, 48.210001, 16.375001);

    private sealed class Source(Func<OsmDataSet> data, double maxArea = 50) : IRoadNetworkSource
    {
        public int Calls { get; private set; }

        public string Name => "fake-source";

        public int Priority => 1;

        public string Attribution => "Fake data";

        public double MaxAreaSquareKilometers => maxArea;

        public Task<OsmDataSet> FetchAsync(BoundingBox area, CancellationToken cancellationToken)
        {
            Calls++;
            return Task.FromResult(data());
        }
    }

    private static OsmDataSet Street(BoundingBox area)
    {
        var c = area.Center;
        return new OsmDataSet(
            [new OsmNode(1, new GeoPoint(c.Latitude, c.Longitude - 0.002)), new OsmNode(2, new GeoPoint(c.Latitude, c.Longitude + 0.002))],
            [new OsmWay(10, [1, 2], OsmTags.Of(("highway", "primary")))],
            DateTimeOffset.UnixEpoch);
    }

    private static (NetworkImportService Service, Source Source, InMemoryNetworkBaselineStore Store, ChannelImportQueue Queue) Create(Func<OsmDataSet>? data = null)
    {
        var source = new Source(data ?? (() => Street(Area)));
        var store = new InMemoryNetworkBaselineStore();
        var queue = new ChannelImportQueue();
        var service = new NetworkImportService(
            new RoadNetworkService([source], NullLogger<RoadNetworkService>.Instance),
            store, new InMemoryImportJobStore(), queue, TimeProvider.System, NullLogger<NetworkImportService>.Instance);
        return (service, source, store, queue);
    }

    [Fact]
    public async Task Import_fetches_compiles_and_stores_a_baseline()
    {
        var (service, source, store, _) = Create();

        var job = await service.StartAsync(Area, Ct);
        Assert.Equal(ImportStatus.Queued, job.Status);
        Assert.Equal(48.2, job.Area.South); // normalised to 5 decimals
        await service.RunAsync(job.Id, Ct);

        var done = await service.GetJobAsync(job.Id, Ct);
        Assert.Equal(ImportStatus.Completed, done!.Status);
        var info = await store.GetAsync(done.BaselineId!.Value, Ct);
        Assert.Equal("fake-source", info!.Source);
        Assert.Equal(2, info.Stats.Links);
        Assert.Contains(NetworkImportService.OsmAttribution, info.Attribution);
        Assert.Contains("Fake data", info.Attribution);
        var package = NetworkPackageWriter.DeserializeGzip((await store.GetPackageAsync(info.Id, Ct))!);
        Assert.Equal(info.Id, package.BaselineId);
        Assert.Equal(1, source.Calls);
        Assert.Single(await store.ListAsync(10, Ct));

        // Running again is a no-op; the same area is reused within the window.
        await service.RunAsync(job.Id, Ct);
        var again = await service.StartAsync(Area, Ct);
        Assert.Equal(ImportStatus.Completed, again.Status);
        Assert.Equal(info.Id, again.BaselineId);
        Assert.Equal(1, source.Calls);
    }

    [Fact]
    public async Task Reimport_replaces_the_active_entry_and_preserves_previous_data()
    {
        var (service, source, store, _) = Create();
        var job = await service.StartAsync(GeoPolygon.FromBoundingBox(Area), "Vienna", RoadSelection.Major, Ct);
        await service.RunAsync(job.Id, Ct);
        var original = Assert.Single(await store.ListAsync(10, Ct));
        Assert.False(original.NeedsReimport);
        Assert.Equal(64, original.ImportVersion!.Length);
        var fresh = await service.ReimportAsync(original.Id, Ct);
        Assert.Equal(ImportStatus.Queued, fresh!.Status);
        Assert.Equal(original.Area, fresh.Area);
        Assert.Equal(original.Name, fresh.Name);
        Assert.Equal(original.Roads, fresh.Roads);
        await service.RunAsync(fresh.Id, Ct);
        Assert.Equal(2, source.Calls);
        var current = Assert.Single(await store.ListAsync(10, Ct));
        Assert.NotEqual(original.Id, current.Id);
        Assert.Equal(original.Id, current.PreviousId);
        Assert.Null(await service.ReimportAsync(original.Id, Ct));
        Assert.NotNull(await store.GetPackageAsync(original.Id, Ct));
        Assert.Null(await service.ReimportAsync(Guid.NewGuid(), Ct));
    }

    [Fact]
    public async Task Failed_reimport_leaves_the_previous_version_active()
    {
        var fail = false;
        var (service, _, store, _) = Create(() => fail ? throw new InvalidOperationException("offline") : Street(Area));
        var job = await service.StartAsync(Area, Ct);
        await service.RunAsync(job.Id, Ct);
        var original = Assert.Single(await store.ListAsync(10, Ct));
        fail = true;
        var next = await service.ReimportAsync(original.Id, Ct);
        await service.RunAsync(next!.Id, Ct);
        Assert.Equal(ImportStatus.Failed, (await service.GetJobAsync(next.Id, Ct))!.Status);
        Assert.Equal(original.Id, Assert.Single(await store.ListAsync(10, Ct)).Id);
    }

    [Theory]
    [InlineData(null)]
    [InlineData("previous")]
    public async Task Legacy_or_changed_version_is_not_reused(string? version)
    {
        var (service, _, store, _) = Create();
        var job = await service.StartAsync(Area, Ct);
        await service.RunAsync(job.Id, Ct);
        var old = Assert.Single(await store.ListAsync(10, Ct)) with { ImportVersion = version };
        Assert.True(old.NeedsReimport);
        await store.SaveAsync(old, [], null, Ct);
        Assert.Equal(ImportStatus.Queued, (await service.StartAsync(Area, Ct)).Status);
    }

    [Fact]
    public async Task Failures_are_recorded_on_the_job()
    {
        var (service, _, _, _) = Create(() => throw new ProviderUnavailableException("fake-source", "down"));

        var job = await service.StartAsync(Area, Ct);
        await service.RunAsync(job.Id, Ct);

        var failed = await service.GetJobAsync(job.Id, Ct);
        Assert.Equal(ImportStatus.Failed, failed!.Status);
        Assert.Contains("failed", failed.Error, StringComparison.Ordinal);
        await service.RunAsync(Guid.NewGuid(), Ct); // unknown job: ignored
    }

    [Fact]
    public async Task Unexpected_failures_are_recorded_and_never_thrown()
    {
        // The import worker is a hosted service: an exception that escapes stops the whole server.
        var (service, _, _, _) = Create(() => throw new IOException("disk full"));

        var job = await service.StartAsync(Area, Ct);
        await service.RunAsync(job.Id, Ct);

        var failed = await service.GetJobAsync(job.Id, Ct);
        Assert.Equal(ImportStatus.Failed, failed!.Status);
        Assert.Equal("disk full", failed.Error);
    }

    /// <summary>A motorway and a residential street that do not touch.</summary>
    private static OsmDataSet MotorwayAndStreet()
    {
        var c = Area.Center;
        return new OsmDataSet(
            [
                new OsmNode(1, new GeoPoint(c.Latitude, c.Longitude - 0.002)), new OsmNode(2, new GeoPoint(c.Latitude, c.Longitude + 0.002)),
                new OsmNode(3, new GeoPoint(c.Latitude + 0.001, c.Longitude - 0.002)), new OsmNode(4, new GeoPoint(c.Latitude + 0.001, c.Longitude + 0.002)),
            ],
            [
                new OsmWay(10, [1, 2], OsmTags.Of(("highway", "motorway"), ("oneway", "yes"))),
                new OsmWay(20, [3, 4], OsmTags.Of(("highway", "residential"))),
            ]);
    }

    private static async Task<Guid> ImportAsync(NetworkImportService service, RoadSelection roads)
    {
        var job = await service.StartAsync(GeoPolygon.FromBoundingBox(Area), null, roads, Ct);
        await service.RunAsync(job.Id, Ct);
        var done = await service.GetJobAsync(job.Id, Ct);
        Assert.Equal(ImportStatus.Completed, done!.Status);
        return done.BaselineId!.Value;
    }

    private static IEnumerable<long?> Ways(byte[] gzipPackage) =>
        NetworkPackageWriter.DeserializeGzip(gzipPackage).Links.Select(l => l.OsmWayId).Distinct().Order();

    [Fact]
    public async Task A_filtered_import_is_not_reused_for_the_full_network()
    {
        var (service, source, store, _) = Create(MotorwayAndStreet);
        var motorways = await ImportAsync(service, RoadSelection.Motorways);

        var all = await ImportAsync(service, RoadSelection.All);

        Assert.NotEqual(motorways, all);
        Assert.Equal([10, 20], Ways((await store.GetPackageAsync(all, Ct))!));
        Assert.Equal(2, source.Calls);
        // The same selection is reused.
        Assert.Equal(motorways, await ImportAsync(service, RoadSelection.Motorways));
        Assert.Equal(all, await ImportAsync(service, RoadSelection.All));
        Assert.Equal(2, source.Calls);
    }

    [Fact]
    public async Task Edits_keep_the_road_selection_of_the_import_and_never_drop_edited_roads()
    {
        var (service, _, store, _) = Create(MotorwayAndStreet);
        var id = await ImportAsync(service, RoadSelection.Motorways);
        var scenarios = new ScenarioService(store, new InMemoryScenarioStore(), new InMemoryRunStore(), TimeProvider.System);

        var speed = await scenarios.CompileAsync(id, [new SetWayTags(10, null, null, new Dictionary<string, string?> { ["maxspeed"] = "80" })], Ct);
        Assert.Equal([10], Ways(speed.GzipPackage));

        // A new road and a reclassified one are the user's own edits: they stay although their class was not imported.
        var c = Area.Center;
        var added = await scenarios.CompileAsync(id,
            [
                new SetWayTags(10, null, null, new Dictionary<string, string?> { ["highway"] = "secondary" }),
                new AddWay(-1, [new WayNode(2), new WayNode(-2, c.Latitude - 0.002, c.Longitude + 0.002)], new Dictionary<string, string> { ["highway"] = "residential" }),
            ], Ct);
        Assert.Equal([-1, 10], Ways(added.GzipPackage));
    }

    [Fact]
    public async Task Rejects_too_small_and_too_large_areas()
    {
        var (service, _, _, _) = Create();

        await Assert.ThrowsAsync<InvalidImportAreaException>(() => service.StartAsync(new BoundingBox(48.2, 16.36, 48.2001, 16.3601), Ct));
        await Assert.ThrowsAsync<AreaTooLargeException>(() => service.StartAsync(new BoundingBox(47, 15, 49, 17), Ct));
        Assert.Equal("x", new InvalidImportAreaException("x").Message);
        Assert.NotNull(new InvalidImportAreaException().Message);
        Assert.Equal("x", new InvalidImportAreaException("x", new InvalidOperationException()).Message);
    }

    [Fact]
    public async Task Queue_delivers_enqueued_jobs()
    {
        var (service, _, _, queue) = Create();
        var job = await service.StartAsync(Area, Ct);
        using var cts = CancellationTokenSource.CreateLinkedTokenSource(Ct);

        await foreach (var id in queue.DequeueAllAsync(cts.Token))
        {
            Assert.Equal(job.Id, id);
            break;
        }
    }
}
