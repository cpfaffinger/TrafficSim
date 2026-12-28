using System;
using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace TrafficSim.Infrastructure.Persistence.Migrations
{
    /// <inheritdoc />
    public partial class NetworkRevisions : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.CreateTable(
                name: "network_revisions",
                columns: table => new
                {
                    previous_id = table.Column<Guid>(type: "uuid", nullable: false),
                    current_id = table.Column<Guid>(type: "uuid", nullable: false)
                },
                constraints: table =>
                {
                    table.PrimaryKey("pk_network_revisions", x => x.previous_id);
                    table.ForeignKey(
                        name: "fk_network_revisions_network_baselines_previous_id",
                        column: x => x.previous_id,
                        principalTable: "network_baselines",
                        principalColumn: "id",
                        onDelete: ReferentialAction.Cascade);
                });

            migrationBuilder.CreateIndex(
                name: "ix_network_revisions_current_id",
                table: "network_revisions",
                column: "current_id",
                unique: true);
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropTable(
                name: "network_revisions");
        }
    }
}
