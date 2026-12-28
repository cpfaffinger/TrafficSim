using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Metadata.Builders;
using NetTopologySuite.Geometries;
using TrafficSim.Domain.Network.Compilation;

namespace TrafficSim.Infrastructure.Persistence;

/// <summary>Row of <c>network_baselines</c>: an immutable compiled network with its gzip package.</summary>
public sealed class NetworkBaselineEntity
{
    public Guid Id { get; set; }

    public required Polygon Area { get; set; }

    /// <summary>Canonical polygon ring for non-rectangular imports (#110), null for rectangles.</summary>
    public string? PolygonRing { get; set; }

    public double South { get; set; }

    public double West { get; set; }

    public double North { get; set; }

    public double East { get; set; }

    public DateTimeOffset CreatedAt { get; set; }

    public required string Source { get; set; }

    [System.ComponentModel.DataAnnotations.Schema.NotMapped]
    public Guid? PreviousId { get; set; }

    [System.ComponentModel.DataAnnotations.Schema.NotMapped]
    public Guid? ReplacedById { get; set; }

    public string? ImportVersion { get; set; }

    /// <summary>User-facing name of the import (#114).</summary>
    public string? Name { get; set; }

    /// <summary>Data basis of the generated scenarios (ActivitySummary JSON, #115).</summary>
    public string? Analysis { get; set; }

    /// <summary>Road classes the import kept (#131); edits are compiled with the same selection.</summary>
    public RoadSelection Roads { get; set; }

    public DateTimeOffset? OsmTimestamp { get; set; }

    public int Nodes { get; set; }

    public int Links { get; set; }

    public int Lanes { get; set; }

    public int Connectors { get; set; }

    public int Signals { get; set; }

    public List<string> Attribution { get; set; } = [];

    public required byte[] Package { get; set; }

    /// <summary>Raw OSM data (gzip JSON) used to re-apply changesets.</summary>
    public byte[]? OsmData { get; set; }
}

// Append-only links keep old packages and scenario references intact, including after a
// replacement is deleted. A unique predecessor prevents two jobs publishing competing copies.
internal sealed class NetworkRevision
{
    public Guid PreviousId { get; set; }

    public Guid CurrentId { get; set; }
}

internal sealed class NetworkRevisionConfiguration : IEntityTypeConfiguration<NetworkRevision>
{
    public void Configure(EntityTypeBuilder<NetworkRevision> builder)
    {
        builder.ToTable("network_revisions");
        builder.HasKey(r => r.PreviousId);
        builder.HasIndex(r => r.CurrentId).IsUnique();
        builder.HasOne<NetworkBaselineEntity>().WithMany().HasForeignKey(r => r.PreviousId).OnDelete(DeleteBehavior.Cascade);
    }
}

internal sealed class NetworkBaselineConfiguration : IEntityTypeConfiguration<NetworkBaselineEntity>
{
    public void Configure(EntityTypeBuilder<NetworkBaselineEntity> builder)
    {
        builder.ToTable("network_baselines");
        builder.HasKey(b => b.Id);
        builder.Property(b => b.Area).HasColumnType("geometry(Polygon,4326)");
        builder.HasIndex(b => b.Area).HasMethod("gist");
        builder.HasIndex(b => b.CreatedAt);
        builder.HasIndex(b => new { b.South, b.West, b.North, b.East });
        builder.Property(b => b.Source).HasMaxLength(64);
        builder.Property(b => b.ImportVersion).HasMaxLength(64);
        builder.Property(b => b.Name).HasMaxLength(120);
        builder.Property(b => b.Analysis).HasColumnType("jsonb");
        builder.Property(b => b.Roads).HasConversion<string>().HasMaxLength(16).HasDefaultValue(RoadSelection.All);
    }
}
