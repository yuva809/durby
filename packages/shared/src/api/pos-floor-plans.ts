import { z } from 'zod';
import { floorPlanLayoutSchema, TABLE_FIELDS } from '../floor-plan/layout';

/** Bodies of the floor plan routes (docs/modules/pos.md → Step 8, ADR 0073). */

/** How many versions the history lists, newest first. */
export const FLOOR_PLAN_HISTORY = 50;

const version = z.int().min(1);

export const floorPlanVersionSchema = z.object({
  version,
  layout: floorPlanLayoutSchema,
});

export const floorPlanVersionInfoSchema = z.object({
  version,
  /** The version this one copies, when it was restored. */
  restoredFrom: version.nullable(),
  tables: z.int(),
  pieces: z.int(),
  createdAt: z.iso.datetime(),
  /** Display name; null for someone without one. */
  createdBy: z.string().nullable(),
});

export const areaFloorPlanResponseSchema = z.object({
  area: z.object({ id: z.uuid(), locationId: z.uuid(), name: z.string() }),
  /** The newest version; null before the first save. */
  latest: floorPlanVersionSchema.nullable(),
  /** The version the screens show; null before the first publish. */
  live: floorPlanVersionSchema.nullable(),
  history: z.array(floorPlanVersionInfoSchema),
});

/** `baseVersion`: the newest version the caller has seen (0 = none); a newer one answers 409. */
const baseVersion = z.int().min(0);

export const saveFloorPlanRequestSchema = z.strictObject({
  baseVersion,
  layout: floorPlanLayoutSchema,
});

export const restoreFloorPlanRequestSchema = z.strictObject({ baseVersion });

/** A choice for a conflict (docs/modules/pos.md → D1): the plan's value, or the one the table has now. */
export const floorPlanResolutionSchema = z.strictObject({
  tableId: z.uuid(),
  field: z.enum(TABLE_FIELDS),
  use: z.enum(['plan', 'current']),
});

export const publishFloorPlanRequestSchema = z.strictObject({
  version,
  /** Tables of the area, in service and not on the plan, to archive. */
  archive: z.array(z.uuid()).max(500).optional(),
  resolutions: z.array(floorPlanResolutionSchema).max(1000).optional(),
});

const fieldValue = z.union([z.string(), z.int(), z.null()]);

/** Why a table can't be archived now: an open order (pos) or a booking that hasn't ended (reservations). */
export const TABLE_IN_USE_REASONS = ['open_order', 'booking'] as const;
/** Why renaming a table deserves a warning: someone is at it or booked on it today. */
export const RENAME_WARNING_REASONS = ['open_order', 'booking_today'] as const;

/** What publishing a version would do (GET …/versions/:version/publish-check), for the publish dialog. */
export const publishCheckResponseSchema = z.object({
  version,
  created: z.array(z.object({ key: z.string(), name: z.string() })),
  changes: z.array(
    z.object({
      tableId: z.uuid(),
      /** The name now. */
      name: z.string(),
      fields: z.array(
        z.object({
          field: z.enum(TABLE_FIELDS),
          from: fieldValue,
          to: fieldValue,
          current: fieldValue,
          /** Changed elsewhere since the draft changed it: needs a choice. */
          conflict: z.boolean(),
        }),
      ),
    }),
  ),
  /** Tables of the area in service that are not on this version. */
  offPlan: z.array(
    z.object({
      tableId: z.uuid(),
      name: z.string(),
      /** The live plan had it: archiving is the default. */
      wasOnPlan: z.boolean(),
      blockers: z.array(z.enum(TABLE_IN_USE_REASONS)),
    }),
  ),
  /** Combinations that include a table not on the plan: archived when one of their tables is. */
  combinations: z.array(z.object({ id: z.uuid(), name: z.string(), tableIds: z.array(z.uuid()) })),
  renames: z.array(
    z.object({
      tableId: z.uuid(),
      from: z.string(),
      to: z.string(),
      reasons: z.array(z.enum(RENAME_WARNING_REASONS)),
    }),
  ),
});

export const publishFloorPlanResponseSchema = z.object({
  /** The live version; a new one when tables were created. */
  version,
  layout: floorPlanLayoutSchema,
  created: z.array(z.object({ id: z.uuid(), name: z.string() })),
  /** Tables archived, and combinations archived with them. */
  archived: z.array(z.uuid()).default([]),
  combinationsArchived: z.array(z.uuid()).default([]),
});

export const livePlansQuerySchema = z.object({ locationId: z.uuid() });

/** The live plan of each area of a location that has one. */
export const livePlansResponseSchema = z.object({
  data: z.array(
    z.object({ areaId: z.uuid(), areaName: z.string(), version, layout: floorPlanLayoutSchema }),
  ),
});

export type FloorPlanVersion = z.infer<typeof floorPlanVersionSchema>;
export type FloorPlanVersionInfo = z.infer<typeof floorPlanVersionInfoSchema>;
export type AreaFloorPlanResponse = z.infer<typeof areaFloorPlanResponseSchema>;
export type SaveFloorPlanRequest = z.infer<typeof saveFloorPlanRequestSchema>;
export type RestoreFloorPlanRequest = z.infer<typeof restoreFloorPlanRequestSchema>;
export type PublishFloorPlanRequest = z.infer<typeof publishFloorPlanRequestSchema>;
export type PublishFloorPlanResponse = z.infer<typeof publishFloorPlanResponseSchema>;
export type FloorPlanResolution = z.infer<typeof floorPlanResolutionSchema>;
export type PublishCheckResponse = z.infer<typeof publishCheckResponseSchema>;
export type TableInUseReason = (typeof TABLE_IN_USE_REASONS)[number];
export type RenameWarningReason = (typeof RENAME_WARNING_REASONS)[number];
export type LivePlansQuery = z.infer<typeof livePlansQuerySchema>;
export type LivePlansResponse = z.infer<typeof livePlansResponseSchema>;
export type LivePlan = LivePlansResponse['data'][number];
