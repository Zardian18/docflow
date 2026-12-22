import { z } from 'zod';
import { SlotInput } from './masters.js';
import { Phase3Tracker } from './phase3.js';
import { Gate, Slot, Team } from './people.js';
import { Channel, DocKind, ShipmentStatus, Tag } from './template.js';

const Instant = z.iso.datetime({ offset: true });
const LocalDate = z.iso.date();
const Comment = z
  .string()
  .trim()
  .max(2000)
  .transform((v) => (v === '' ? null : v))
  .nullable()
  .optional()
  .default(null);

export const ORDER_STATUSES = ['ACTIVE', 'NO_ACTION_NEEDED', 'DONE', 'CANCELLED'] as const;
export const OrderStatus = z.enum(ORDER_STATUSES);
export type OrderStatus = z.infer<typeof OrderStatus>;
export const ORDER_STATUS_LABEL: Record<OrderStatus, string> = {
  ACTIVE: 'In progress',
  NO_ACTION_NEEDED: 'No Action Needed',
  DONE: 'Done',
  CANCELLED: 'Cancelled',
};

export const TASK_STATUSES = ['WAITING', 'OPEN', 'DONE', 'CANCELLED'] as const;
export const TaskStatus = z.enum(TASK_STATUSES);
export type TaskStatus = z.infer<typeof TaskStatus>;

/** A day-counter, always with the moment it counts from (brief, cross-cutting 3) */
export const Clock = z.object({ days: z.number().int().nonnegative(), since: Instant }).nullable();
export type Clock = z.infer<typeof Clock>;

/** The first order number, from the running sequence; the Creator can change it to the PI's (D27) */
export const orderRef = (n: number) => `ORD-${String(n).padStart(4, '0')}`;

export const OrderRef = z
  .string()
  .trim()
  .min(1, 'Enter the order number')
  .max(40, 'Use at most 40 characters')
  .regex(/^[A-Za-z0-9][A-Za-z0-9 ./_-]*$/, 'Use letters, digits, spaces and . / _ - only');

// ---- Creating an order (Q2: Marketing; Q61: named people may be changed for this order) ----

export const OrderCreate = z.object({
  buyerId: z.uuid('Choose a buyer'),
  notes: z
    .string()
    .trim()
    .max(2000)
    .transform((v) => (v === '' ? null : v))
    .nullable()
    .optional()
    .default(null),
  /** Marketing's changes to the buyer's default chain, for this order only (D27) */
  slots: z.array(SlotInput).max(20).default([]),
  /** A document for the Creator to prepare the CBM from, uploaded with /uploads/presign (D48) */
  uploadId: z.uuid().optional(),
});
export type OrderCreate = z.input<typeof OrderCreate>;

// ---- Reading orders ----------------------------------------------------------

export const Holder = z.object({
  team: Team.nullable(),
  slot: Slot.nullable(),
  label: z.string(),
  /** Named people on the slot, for a slot holder */
  people: z.array(z.string()),
});
export type Holder = z.infer<typeof Holder>;

/**
 * Artwork requested during CBM preparation and not accepted yet (D51): who has it, how many
 * requests, and since when (the longest-waiting one). For tracking; says nothing about content.
 */
export const ArtworkWait = z.object({
  state: z.enum(['DESIGN', 'REGULATION', 'CLARIFY', 'CREATOR']),
  count: z.number().int().positive(),
  since: Instant,
});
export type ArtworkWait = z.infer<typeof ArtworkWait>;
export const ARTWORK_WAIT_LABEL: Record<ArtworkWait['state'], { title: string; holder: string }> = {
  DESIGN: { title: 'Artwork requested', holder: 'Design team' },
  REGULATION: { title: 'Artwork being checked', holder: 'Regulation team' },
  CLARIFY: { title: 'Design asked a question', holder: 'Creator' },
  CREATOR: { title: 'Artwork ready to accept', holder: 'Creator' },
};

export const OrderSummary = z.object({
  id: z.uuid(),
  number: z.number().int(),
  /** The order number people use: ORD-0007 at first, or the PI's number (D27) */
  ref: z.string(),
  buyerName: z.string(),
  status: OrderStatus,
  phase: z.number().int().min(1).max(3),
  /** Titles of the steps open right now */
  current: z.array(z.string()),
  /** Shown instead of the CBM step while artwork is out (D51) */
  artwork: z.array(ArtworkWait).default([]),
  phase3Tracker: Phase3Tracker.nullable(),
  trackerA: Clock,
  trackerB: Clock,
  createdAt: Instant,
  updatedAt: Instant,
});
export type OrderSummary = z.infer<typeof OrderSummary>;

export const ORDER_SORTS = [
  'updated',
  'created',
  'number',
  'buyer',
  'trackerA',
  'trackerB',
] as const;
export const OrderListQuery = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
  status: OrderStatus.optional(),
  phase: z.coerce.number().int().min(1).max(3).optional(),
  buyerId: z.uuid().optional(),
  stepKey: z.string().max(60).optional(),
  createdFrom: Instant.optional(),
  createdTo: Instant.optional(),
  q: z.string().trim().max(100).optional(),
  sort: z.enum(ORDER_SORTS).default('updated'),
  dir: z.enum(['asc', 'desc']).default('desc'),
});
export type OrderListQuery = z.input<typeof OrderListQuery>;

export const ReviewDoc = z.object({
  id: z.uuid(),
  kind: DocKind,
  documentName: z.string().nullish(),
  setNumber: z.number().int().positive().nullish(),
  fileName: z.string(),
  fileMime: z.string(),
});
export type ReviewDoc = z.infer<typeof ReviewDoc>;

export const TaskView = z.object({
  id: z.uuid(),
  stepKey: z.string(),
  title: z.string(),
  kind: z.string(),
  phase: z.number().int(),
  productId: z.uuid().nullable(),
  productName: z.string().nullable(),
  status: TaskStatus,
  tag: Tag.nullable(),
  /** Review loop: SUBMITTER/REVIEWER. Approval chain: the stage key */
  side: z.string().nullable(),
  run: z.number().int(),
  holder: Holder.nullable(),
  openedAt: Instant.nullable(),
  /** When the current holder got it */
  waitingSince: Instant.nullable(),
  doneAt: Instant.nullable(),
  doneByName: z.string().nullable(),
  /** Tracker C for the current holder (time they have held it in total) */
  held: Clock,
  /** The CBM step while artwork is out: who really has it (D51) */
  artwork: z.array(ArtworkWait).default([]),
  /** The CBM step once all artwork was accepted: since when it is back with the Creator */
  backSince: Instant.nullable().default(null),
  /** What the signed-in person can do on it now */
  actions: z.array(z.string()),
  /** The latest version of each document this step is about, that this person may open */
  coverToken: z.string().nullable(),
  incomingComment: z.string().nullable(),
  reviewDocs: z.array(ReviewDoc),
});
export type TaskView = z.infer<typeof TaskView>;

export const OrderDocument = z.object({
  isFinalCbm: z.boolean(),
  id: z.uuid(),
  kind: DocKind,
  documentName: z.string().nullish(),
  setNumber: z.number().int().positive().nullish(),
  fileName: z.string(),
  fileMime: z.string(),
  fileSize: z.number().int(),
  uploadedByName: z.string(),
  uploadedAt: Instant,
  taskId: z.uuid().nullable(),
  roundId: z.uuid().nullable(),
  /** A component's PO (D29) */
  componentId: z.uuid().nullable(),
  privateTo: z.array(z.string()).nullable(),
});
export type OrderDocument = z.infer<typeof OrderDocument>;

/** One PDF of a new-product artwork set (D44), listed beside the order's documents */
export const OrderArtworkFile = z.object({
  id: z.uuid(),
  requestId: z.uuid(),
  productName: z.string(),
  documentName: z.string(),
  setNumber: z.number().int().positive(),
  fileName: z.string(),
  fileMime: z.string().default('application/pdf'),
  fileSize: z.number().int(),
});
export type OrderArtworkFile = z.infer<typeof OrderArtworkFile>;

export const ChannelRound = z.object({
  id: z.uuid(),
  taskId: z.uuid(),
  channel: Channel,
  round: z.number().int(),
  productName: z.string().nullable(),
  submittedByName: z.string().nullable(),
  submittedAt: Instant.nullable(),
  submitComment: z.string().nullable(),
  verdict: z.enum(['CONFIRMED', 'RETURNED']).nullable(),
  verdictByName: z.string().nullable(),
  verdictAt: Instant.nullable(),
  verdictComment: z.string().nullable(),
  returnedToTeam: Team.nullable(),
  /** Private submission / verdict: who it is shared with (D29); null when not private */
  submitPrivateTo: z.array(z.string()).nullable(),
  verdictPrivateTo: z.array(z.string()).nullable(),
});
export type ChannelRound = z.infer<typeof ChannelRound>;

export const ApprovalVote = z.object({
  taskId: z.uuid(),
  run: z.number().int(),
  stage: z.string(),
  employeeName: z.string(),
  vote: z.enum(['APPROVE', 'REJECT']),
  comment: z.string().nullable(),
  privateTo: z.array(z.string()).nullable(),
  at: Instant,
});
export type ApprovalVote = z.infer<typeof ApprovalVote>;

export const Payment = z.object({
  id: z.uuid(),
  kind: z.enum(['ADVANCE', 'BALANCE']),
  receivedOn: LocalDate,
  amount: z.string(),
  currency: z.string(),
  reference: z.string().nullable(),
  verifiedByName: z.string(),
  verifiedAt: Instant,
  comment: z.string().nullable(),
  privateTo: z.array(z.string()).nullable(),
});
export type Payment = z.infer<typeof Payment>;

export const Checkpoint = z.object({
  id: z.uuid(),
  status: ShipmentStatus,
  note: z.string().nullable(),
  happenedOn: LocalDate,
  loggedByName: z.string(),
  loggedAt: Instant,
  privateTo: z.array(z.string()).nullable(),
});
export type Checkpoint = z.infer<typeof Checkpoint>;

export const OrderSlot = z.object({
  slot: Slot,
  people: z.array(z.object({ id: z.uuid(), name: z.string() })),
  gate: Gate.nullable(),
});

export const OrderProduct = z.object({
  id: z.uuid(),
  name: z.string(),
  position: z.number().int(),
});

export const OrderDetail = OrderSummary.extend({
  notes: z.string().nullable(),
  createdByName: z.string(),
  templateKey: z.string(),
  templateVersion: z.number().int(),
  closedAt: Instant.nullable(),
  cancelReason: z.string().nullable(),
  slots: z.array(OrderSlot),
  products: z.array(OrderProduct),
  tasks: z.array(TaskView),
  documents: z.array(OrderDocument),
  /** Submitted artwork PDFs; only for people who can see this order's artwork (D44) */
  artworkFiles: z.array(OrderArtworkFile).default([]),
  rounds: z.array(ChannelRound),
  votes: z.array(ApprovalVote),
  payments: z.array(Payment),
  checkpoints: z.array(Checkpoint),
  canEditComponents: z.boolean(),
  canCancel: z.boolean(),
  canSeeComponents: z.boolean(),
  canSeeArtwork: z.boolean().default(false),
  /** The Creator (and Marketing, Admin) can change the order number (D27) */
  canRename: z.boolean(),
  canPostMarketingUpdate: z.boolean(),
  /** Approval slots Marketing can still change for this order: their stage hasn't started */
  editableSlots: z.array(Slot),
  /** Phases this person sees only as one line (D29: Phase 2 for Marketing alone) */
  hiddenPhases: z.array(z.number().int()),
  /** Purchase orders (D30): Materials attaches them while the tables are open; approvers view */
  poAccess: z.enum(['NONE', 'VIEW', 'UPLOAD']),
});
export type OrderDetail = z.infer<typeof OrderDetail>;

// ---- Acting on a task ----------------------------------------------------------

export const TASK_ACTIONS = [
  'COMPLETE',
  'SUBMIT',
  'CONFIRM',
  'RETURN',
  'APPROVE',
  'REJECT',
  'LOG',
  'CHECKPOINT',
  'CLOSE',
] as const;
export const TaskAction = z.enum(TASK_ACTIONS);
export type TaskAction = z.infer<typeof TaskAction>;

export const PaymentInput = z.object({
  amount: z
    .string()
    .trim()
    .regex(/^\d{1,12}(\.\d{1,2})?$/, 'Enter an amount, e.g. 125000.50'),
  currency: z.string().trim().toUpperCase().length(3, 'Use a 3-letter code, e.g. INR'),
  reference: z
    .string()
    .trim()
    .max(120)
    .transform((v) => (v === '' ? null : v))
    .nullable()
    .optional()
    .default(null),
});
export type PaymentInput = z.input<typeof PaymentInput>;

/**
 * A private message (D29): only these people and teams see it, plus, always, the order's
 * approvers, the writer, whoever the step goes to, and Admin.
 */
export const PrivateTo = z.object({
  attachmentUploadId: z.uuid().optional(),
  employeeIds: z.array(z.uuid()).max(50).default([]),
  teams: z.array(Team).max(6).default([]),
});
export type PrivateTo = z.input<typeof PrivateTo>;

export const MarketingUpdate = z.strictObject({
  attachmentUploadId: z.uuid().optional(),
  privateTo: PrivateTo.omit({ attachmentUploadId: true }).strict().optional(),
  comment: z.string().trim().min(1).max(4000),
});
export type MarketingUpdate = z.input<typeof MarketingUpdate>;

/** One body for every task action; the engine checks which fields each step needs. */
const batchText = z.string().trim().min(1).max(200);
const positiveDecimal = z
  .string()
  .trim()
  .regex(/^\d+(?:\.\d+)?$/)
  .max(32)
  .refine((v) => Number(v) > 0, 'Must be positive');
export const ProductionBatch = z.object({
  productId: z.uuid(),
  batchNo: batchText,
  manufacturer: batchText,
  expiry: LocalDate,
  packedKg: positiveDecimal,
  quantity: positiveDecimal,
  unit: batchText,
  coaText: z.string().trim().min(1).max(2000),
  uploadId: z.uuid(),
});
export type ProductionBatch = z.infer<typeof ProductionBatch>;
export const ProductionDetail = ProductionBatch.omit({ uploadId: true }).extend({
  orderId: z.uuid(),
  orderRef: z.string(),
  productName: z.string(),
  documentId: z.uuid(),
  fileName: z.string(),
  fileMime: z.string(),
});
export const TaskActionRequest = z.object({
  coverToken: z.string().min(1).max(4096).optional(),
  batches: z.array(ProductionBatch).min(1).optional(),
  action: TaskAction,
  comment: Comment,
  /** Files uploaded first with /uploads/presign, attached as documents of these kinds */
  uploads: z
    .array(
      z.object({
        uploadId: z.uuid(),
        kind: DocKind,
        documentName: z.string().trim().min(1).max(160).optional(),
      }),
    )
    .max(10)
    .default([]),
  /** The PI task: the order's products, in order */
  products: z.array(z.string().trim().min(1).max(120)).max(50).optional(),
  /** The PI task: the order number, changed to match the PI (D27) */
  orderRef: OrderRef.optional(),
  payment: PaymentInput.optional(),
  /** Production QA returns: which team gets it back */
  toTeam: Team.optional(),
  shipmentStatus: ShipmentStatus.optional(),
  /** Present: the action and its comment are private to this audience (D29) */
  privateTo: PrivateTo.optional(),
});
export type TaskActionRequest = z.input<typeof TaskActionRequest>;

export const CancelOrderRequest = z.object({
  reason: z.string().trim().min(1, 'Give a reason').max(1000),
});

export const RenameOrderRequest = z.object({ ref: OrderRef });

/** Marketing changes one approval slot of this order, before its stage starts (D27) */
export const OrderSlotUpdate = z.object({
  /** Empty only for a slot the template makes optional (D48); the server checks */
  employeeIds: z.array(z.uuid()).max(20),
  gate: Gate,
  reason: z
    .string()
    .trim()
    .max(1000)
    .transform((v) => (v === '' ? null : v))
    .nullable()
    .optional()
    .default(null),
});
export type OrderSlotUpdate = z.input<typeof OrderSlotUpdate>;

export const ReplaceSlotPersonRequest = z.object({
  slot: Slot,
  fromEmployeeId: z.uuid(),
  toEmployeeId: z.uuid(),
  reason: z.string().trim().min(1, 'Give a reason').max(1000),
});

// ---- Dashboards (Q8, Q53, Q54) ----------------------------------------------------

export const WorkItem = z.object({
  phase3Tracker: Phase3Tracker.nullable(),
  taskId: z.uuid(),
  orderId: z.uuid(),
  orderRef: z.string(),
  buyerName: z.string(),
  stepKey: z.string(),
  title: z.string(),
  phase: z.number().int(),
  productName: z.string().nullable(),
  tag: Tag.nullable(),
  cover: z.boolean(),
  /** The original team or slot holding the task */
  as: z.object({ team: Team.nullable(), slot: Slot.nullable(), label: z.string() }),
  waitingSince: Instant,
  held: Clock,
  /** The CBM step while artwork is out: who really has it (D51) */
  artwork: z.array(ArtworkWait).default([]),
  trackerA: Clock,
  trackerB: Clock,
  actions: z.array(z.string()),
  /** The latest version of what this step is about, to open straight from the dashboard */
  documents: z.array(ReviewDoc),
});
export type WorkItem = z.infer<typeof WorkItem>;

export const WORK_SORTS = ['waiting', 'held', 'order', 'buyer', 'trackerA', 'trackerB'] as const;
export const WorkQuery = z.object({
  /** A team, or "NAMED" for slot work; all when absent */
  tab: z.union([Team, z.literal('NAMED'), z.literal('COVER')]).optional(),
  buyerId: z.uuid().optional(),
  stepKey: z.string().max(60).optional(),
  tag: Tag.optional(),
  since: Instant.optional(),
  until: Instant.optional(),
  q: z.string().trim().max(100).optional(),
  sort: z.enum(WORK_SORTS).default('waiting'),
  // Oldest first: the longest-waiting task is at the top (brief, cross-cutting 4)
  dir: z.enum(['asc', 'desc']).default('asc'),
});
export type WorkQuery = z.input<typeof WorkQuery>;

export const PrivateAttachment = z.object({ id: z.uuid(), fileName: z.string() });
export type PrivateAttachment = z.infer<typeof PrivateAttachment>;

/** Private messages stay available after the recipient opens them. */
export const Notice = z.object({
  phase3Tracker: Phase3Tracker.nullable(),
  attachment: PrivateAttachment.nullable(),
  id: z.uuid(),
  kind: z.enum(['PRIVATE_MESSAGE', 'PAYMENT_PROOF']),
  unread: z.boolean(),
  orderId: z.uuid(),
  orderRef: z.string(),
  buyerName: z.string(),
  taskId: z.uuid().nullable(),
  title: z.string(),
  actorName: z.string().nullable(),
  comment: z.string().nullable(),
  at: Instant,
});
export type Notice = z.infer<typeof Notice>;

export const WorkResponse = z.object({
  viewerId: z.uuid(),
  /** Open holder intervals for the authenticated actor, independent of display filters. */
  assignmentIds: z.array(z.uuid()),
  reminders: z.array(
    z.object({
      id: z.uuid(),
      taskId: z.uuid(),
      orderId: z.uuid(),
      orderRef: z.string(),
      title: z.string(),
      productName: z.string().nullable(),
      waitingSince: Instant,
    }),
  ),
  items: z.array(WorkItem),
  /** Counts per tab, unfiltered */
  tabs: z.array(z.object({ tab: z.string(), label: z.string(), count: z.number().int() })),
  buyers: z.array(z.object({ id: z.uuid(), name: z.string() })),
  /** Accessible private messages and unread payment proof notices. */
  notices: z.array(Notice),
});
export type WorkResponse = z.infer<typeof WorkResponse>;

// ---- Component tables (brief Phase 2, D24 field list) ---------------------------------

export const COMPONENT_FIELDS = [
  'name',
  'kind',
  'poQuantity',
  'orderQuantity',
  'poDate',
  'dispatchDate',
  'deliverDate',
  'lrDetails',
  'challanNo',
  'tridentRemark',
  'tnsRemark',
] as const;
export type ComponentField = (typeof COMPONENT_FIELDS)[number];

export const COMPONENT_FIELD_LABEL: Record<ComponentField, string> = {
  name: 'Prod Name',
  kind: 'Type',
  poQuantity: 'PO Quantity',
  orderQuantity: 'Order Quantity',
  poDate: 'PO Date',
  dispatchDate: 'Dispatch Date',
  deliverDate: 'Deliver Date',
  lrDetails: 'LR Details',
  challanNo: 'Challan No.',
  tridentRemark: 'Trident Remark',
  tnsRemark: 'TNS Remark',
};

const OptText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .transform((v) => (v === '' ? null : v))
    .nullable();
const OptDate = LocalDate.nullable();

export const COMPONENT_STATUSES = ['NOT_ORDERED', 'ORDERED', 'DISPATCHED', 'DELIVERED'] as const;
export const ComponentStatus = z.enum(COMPONENT_STATUSES);
export type ComponentStatus = z.infer<typeof ComponentStatus>;
export const COMPONENT_STATUS_LABEL: Record<ComponentStatus, string> = {
  NOT_ORDERED: 'Not ordered',
  ORDERED: 'Ordered',
  DISPATCHED: 'Dispatched',
  DELIVERED: 'Delivered',
};

/** What the hand-over to Production needs on every component (D27); the rest is optional */
export const COMPONENT_REQUIRED_FIELDS = [
  'poDate',
  'dispatchDate',
  'deliverDate',
  'challanNo',
  'lrDetails',
] as const satisfies readonly ComponentField[];

/** Calendar days between two moments; `running` while the end hasn't happened yet */
export const DayCount = z
  .object({ days: z.number().int().nonnegative(), running: z.boolean() })
  .nullable();
export type DayCount = z.infer<typeof DayCount>;

export const Component = z.object({
  id: z.uuid(),
  productId: z.uuid(),
  srNo: z.number().int(),
  name: z.string(),
  kind: Tag,
  poQuantity: z.string().nullable(),
  orderQuantity: z.string().nullable(),
  poDate: LocalDate.nullable(),
  dispatchDate: LocalDate.nullable(),
  deliverDate: LocalDate.nullable(),
  lrDetails: z.string().nullable(),
  challanNo: z.string().nullable(),
  tridentRemark: z.string().nullable(),
  tnsRemark: z.string().nullable(),
  status: ComponentStatus,
  /** Production start → PO Date: still counting until ordered (D27) */
  orderingDays: DayCount,
  /** PO Date → Deliver Date: still counting until delivered (C5, D27) */
  deliveryDays: DayCount,
  /** Fields still needed before Materials can hand over to Production (D27) */
  missing: z.array(z.enum(COMPONENT_FIELDS)),
  /** The latest PO for this component, when this person may open it (D29) */
  po: z
    .object({
      id: z.uuid(),
      kind: DocKind,
      documentName: z.string().nullish(),
      setNumber: z.number().int().positive().nullish(),
      fileName: z.string(),
      fileMime: z.string(),
    })
    .nullable(),
  hasPo: z.boolean(),
  /** The latest reason Materials gave for a change to this row (D28) */
  note: z.object({ text: z.string(), byName: z.string(), at: Instant }).nullable(),
  delivered: z.boolean(),
  updatedAt: Instant,
});
export type Component = z.infer<typeof Component>;

export const ComponentInput = z.object({
  name: z.string().trim().min(1, 'Required').max(160),
  kind: Tag,
  poQuantity: OptText(60).optional(),
  orderQuantity: OptText(60).optional(),
  poDate: OptDate.optional(),
  /** Record a missing milestone with the server’s India date. Never redates an existing one. */
  markDispatched: z.boolean().optional(),
  markDelivered: z.boolean().optional(),
  lrDetails: OptText(200).optional(),
  challanNo: OptText(80).optional(),
  tridentRemark: OptText(1000).optional(),
  tnsRemark: OptText(1000).optional(),
  /** Why, kept with the change in the row's history */
  comment: Comment,
});
export type ComponentInput = z.input<typeof ComponentInput>;

const ProductTables = z.array(
  z.object({
    id: z.uuid(),
    name: z.string(),
    position: z.number().int(),
    components: z.array(Component),
    delivered: z.number().int(),
    total: z.number().int(),
  }),
);
export const ComponentTables = z.object({
  products: ProductTables,
  frozenAt: Instant.nullable(),
  reworkDays: z.number().int().nullable(),
  revisions: z.array(
    z.object({
      id: z.uuid(),
      number: z.number().int(),
      team: Team,
      reason: z.string().nullable(),
      rejectedAt: Instant,
      submittedAt: Instant.nullable(),
      decidedAt: Instant.nullable(),
      acceptedAt: Instant.nullable(),
      decision: z.enum(['RETURNED', 'CONFIRMED']).nullable(),
      fixDays: z.number().int().nullable(),
      totalDays: z.number().int().nullable(),
      editable: z.boolean(),
      products: ProductTables,
    }),
  ),
  editable: z.boolean(),
  trackerA: Clock,
  trackerB: Clock,
});
export type ComponentTables = z.infer<typeof ComponentTables>;

export const ComponentChange = z.object({
  id: z.uuid(),
  field: z.string(),
  oldValue: z.string().nullable(),
  newValue: z.string().nullable(),
  comment: z.string().nullable(),
  actorName: z.string(),
  at: Instant,
});
export type ComponentChange = z.infer<typeof ComponentChange>;

// ---- Timeline (brief, cross-cutting 5) ---------------------------------------------

export const OrderEvent = z.object({
  attachment: PrivateAttachment.nullable(),
  id: z.uuid(),
  type: z.string(),
  stepKey: z.string().nullable(),
  taskId: z.uuid().nullable(),
  actorName: z.string().nullable(),
  actingAs: z.string().nullable(),
  comment: z.string().nullable(),
  /** A private message: who it is shared with (D29); null when everyone may see it */
  privateTo: z.array(z.string()).nullable(),
  details: z.record(z.string(), z.unknown()),
  at: Instant,
});
export type OrderEvent = z.infer<typeof OrderEvent>;
