import {
  COMPONENT_FIELD_LABEL,
  COMPONENT_REQUIRED_FIELDS,
  COMPONENT_STATUS_LABEL,
  TEAM_LABEL,
  TAG_LABEL,
  TAGS,
  type Component,
  type ComponentField,
  type ComponentInput,
  type ComponentStatus,
  type DayCount,
  type Tag,
} from '@docflow/shared';
import { useMutation, useQuery } from '@tanstack/react-query';
import { History, Pencil, Plus } from 'lucide-react';
import { useId, useState } from 'react';
import { toast } from 'sonner';
import { DocumentButtons } from '@/components/DocumentButtons';
import { FormError } from '@/components/forms';
import { IndiaActionDate } from '@/components/IndiaActionDate';
import { EmptyState, ErrorState, ListSkeleton } from '@/components/States';
import { StatusPill } from '@/components/StatusPill';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Textarea } from '@/components/ui/textarea';
import { api, errorMessage } from '@/lib/api';
import { useRefreshOrder } from '@/lib/refresh';
import { formatDateTime, formatIndiaDate } from '@/lib/format';
import { clockText, days } from '@/lib/labels';
import type { PillTone } from '@/components/StatusPill';

const indiaTime = new Intl.DateTimeFormat('en-IN', {
  timeZone: 'Asia/Kolkata',
  dateStyle: 'medium',
  timeStyle: 'short',
});
const qaTime = (iso: string) => indiaTime.format(new Date(iso)) + ' IST';

const STATUS_TONE: Record<ComponentStatus, PillTone> = {
  NOT_ORDERED: 'grey',
  ORDERED: 'blue',
  DISPATCHED: 'amber',
  DELIVERED: 'green',
};

/** What the hand-over to Production needs on every row (D27); the rest is optional */
const required = (k: ComponentField) =>
  (COMPONENT_REQUIRED_FIELDS as readonly ComponentField[]).includes(k);
const labelOf = (k: ComponentField) =>
  `${COMPONENT_FIELD_LABEL[k]}${required(k) ? ' (needed for hand-over)' : ''}`;

/** A day count that is still running, or how long it took once it ended */
function DayCountCell({ count, since }: { count: DayCount; since: string }) {
  if (!count) return <span className="text-muted-foreground">—</span>;
  return count.running ? (
    <span className="flex flex-col">
      <span className="text-status-amber font-medium">{days(count.days)}</span>
      <span className="text-muted-foreground text-xs">since {since}, counting</span>
    </span>
  ) : (
    <span className="flex flex-col">
      <span className="font-medium">took {days(count.days)}</span>
    </span>
  );
}

type Draft = Required<Omit<ComponentInput, 'comment'>> & { comment: string };

const blank = (): Draft => ({
  name: '',
  kind: 'RAW_MATERIAL',
  poQuantity: '',
  orderQuantity: '',
  poDate: null,
  markDispatched: false,
  markDelivered: false,
  lrDetails: '',
  challanNo: '',
  tridentRemark: '',
  tnsRemark: '',
  comment: '',
});

const fromRow = (c: Component): Draft => ({
  name: c.name,
  kind: c.kind,
  poQuantity: c.poQuantity ?? '',
  orderQuantity: c.orderQuantity ?? '',
  poDate: c.poDate,
  markDispatched: false,
  markDelivered: false,
  lrDetails: c.lrDetails ?? '',
  challanNo: c.challanNo ?? '',
  tridentRemark: c.tridentRemark ?? '',
  tnsRemark: c.tnsRemark ?? '',
  comment: '',
});

function ComponentDialog({
  orderId,
  productId,
  productName,
  row,
  revisionId,
  open,
  onOpenChange,
}: {
  orderId: string;
  productId: string;
  productName: string;
  row: Component | null;
  revisionId?: string;
  open: boolean;
  onOpenChange: (o: boolean) => void;
}) {
  const id = useId();
  const refresh = useRefreshOrder(orderId, ['components', 'order', 'timeline', 'work']);
  const [draft, setDraft] = useState<Draft>(row ? fromRow(row) : blank());
  const set = <K extends keyof Draft>(k: K, v: Draft[K]) => setDraft((d) => ({ ...d, [k]: v }));
  const save = useMutation({
    mutationFn: () => {
      const body: ComponentInput = { ...draft, comment: draft.comment || null };
      return row
        ? revisionId
          ? api.components.updateRevision(row.id, revisionId, body)
          : api.components.update(row.id, body)
        : api.components.add(orderId, productId, body);
    },
    onSuccess: () => {
      toast.success(row ? `Saved ${draft.name}` : `Added ${draft.name}`);
      void refresh();
      onOpenChange(false);
    },
  });
  const text = (
    k: 'poQuantity' | 'orderQuantity' | 'lrDetails' | 'challanNo',
    placeholder?: string,
  ) => (
    <div className="flex flex-col gap-1.5">
      <Label htmlFor={`${id}-${k}`} className="text-muted-foreground text-[13px] font-normal">
        {labelOf(k)}
      </Label>
      <Input
        id={`${id}-${k}`}
        placeholder={placeholder}
        value={draft[k] ?? ''}
        onChange={(e) => set(k, e.target.value)}
      />
    </div>
  );
  const poDateField = (
    <div className="flex flex-col gap-1.5">
      <Label htmlFor={`${id}-poDate`} className="text-muted-foreground text-[13px] font-normal">
        {labelOf('poDate')}
      </Label>
      <Input
        id={`${id}-poDate`}
        type="date"
        value={draft.poDate ?? ''}
        onChange={(e) => set('poDate', e.target.value || null)}
      />
    </div>
  );
  const milestone = (
    field: 'dispatchDate' | 'deliverDate',
    mark: 'markDispatched' | 'markDelivered',
    label: string,
  ) => {
    const recorded = row?.[field];
    return (
      <div className="flex flex-col gap-1.5">
        <span className="text-muted-foreground text-[13px]">{labelOf(field)}</span>
        {recorded ? (
          <time className="text-sm" dateTime={recorded}>
            {recorded}
          </time>
        ) : (
          <Label className="min-h-8 gap-2 text-[13px] font-normal">
            <input
              type="checkbox"
              checked={draft[mark]}
              onChange={(e) => set(mark, e.target.checked)}
            />
            {label}
          </Label>
        )}
      </div>
    );
  };
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90svh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>
            {row ? `Edit ${row.name}` : `Add a component to ${productName}`}
          </DialogTitle>
          <DialogDescription>
            A name and type are enough to list a component; fill in the rest as it is ordered,
            dispatched and delivered. Production can start once every component has its dates,
            Challan No. and LR Details. Every change is kept in the row’s history.
          </DialogDescription>
        </DialogHeader>
        <form
          id={`${id}-form`}
          noValidate
          className="grid gap-3 sm:grid-cols-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (draft.name.trim()) save.mutate();
          }}
        >
          <div className="sm:col-span-2">
            <FormError message={save.error ? errorMessage(save.error) : undefined} />
          </div>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor={`${id}-name`} className="text-muted-foreground text-[13px] font-normal">
              {COMPONENT_FIELD_LABEL.name}
            </Label>
            <Input
              id={`${id}-name`}
              value={draft.name}
              onChange={(e) => set('name', e.target.value)}
              aria-invalid={!draft.name.trim()}
            />
          </div>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor={`${id}-kind`} className="text-muted-foreground text-[13px] font-normal">
              Type
            </Label>
            <Select value={draft.kind} onValueChange={(v) => set('kind', v as Tag)}>
              <SelectTrigger id={`${id}-kind`} className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {TAGS.map((t) => (
                  <SelectItem key={t} value={t}>
                    {TAG_LABEL[t]}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          {text('poQuantity', 'What the buyer ordered')}
          {text('orderQuantity', 'What was made')}
          {poDateField}
          <fieldset className="grid gap-3 sm:col-span-2 sm:grid-cols-2">
            <legend className="mb-2">
              <IndiaActionDate />
            </legend>
            {milestone('dispatchDate', 'markDispatched', 'Record dispatch')}
            {milestone('deliverDate', 'markDelivered', 'Record delivery')}
          </fieldset>
          {text('lrDetails')}
          {text('challanNo')}
          <div className="flex flex-col gap-1.5 sm:col-span-2">
            <Label
              htmlFor={`${id}-trident`}
              className="text-muted-foreground text-[13px] font-normal"
            >
              Trident Remark
            </Label>
            <Textarea
              id={`${id}-trident`}
              rows={2}
              value={draft.tridentRemark ?? ''}
              onChange={(e) => set('tridentRemark', e.target.value)}
            />
          </div>
          <div className="flex flex-col gap-1.5 sm:col-span-2">
            <Label htmlFor={`${id}-tns`} className="text-muted-foreground text-[13px] font-normal">
              TNS Remark (manufacturer)
            </Label>
            <Textarea
              id={`${id}-tns`}
              rows={2}
              value={draft.tnsRemark ?? ''}
              onChange={(e) => set('tnsRemark', e.target.value)}
            />
          </div>
          <div className="flex flex-col gap-1.5 sm:col-span-2">
            <Label
              htmlFor={`${id}-comment`}
              className="text-muted-foreground text-[13px] font-normal"
            >
              Why (optional, shown in the Notes column and kept in the history)
            </Label>
            <Input
              id={`${id}-comment`}
              value={draft.comment}
              onChange={(e) => set('comment', e.target.value)}
            />
          </div>
        </form>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button type="submit" form={`${id}-form`} disabled={save.isPending || !draft.name.trim()}>
            {save.isPending ? 'Saving…' : row ? 'Save' : 'Add component'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function HistoryDialog({ row, onClose }: { row: Component | null; onClose: () => void }) {
  const history = useQuery({
    queryKey: ['component-history', row?.id],
    enabled: Boolean(row),
    queryFn: ({ signal }) => api.components.history(row!.id, signal),
  });
  return (
    <Dialog open={row !== null} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[90svh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>History of {row?.name}</DialogTitle>
          <DialogDescription>Every change to this row, newest first.</DialogDescription>
        </DialogHeader>
        {history.isPending ? (
          <ListSkeleton rows={3} />
        ) : history.error ? (
          <ErrorState error={history.error} onRetry={() => history.refetch()} />
        ) : (
          <ol className="flex flex-col gap-2 text-[13px]">
            {history.data!.map((c) => (
              <li key={c.id} className="border-b pb-2 last:border-0">
                <b className="font-medium">
                  {c.field === 'note'
                    ? 'Note'
                    : c.field in COMPONENT_FIELD_LABEL
                      ? COMPONENT_FIELD_LABEL[c.field as keyof typeof COMPONENT_FIELD_LABEL]
                      : c.field}
                </b>
                {c.field !== 'note' && (
                  <>
                    : {c.oldValue ?? '—'} → {c.newValue ?? '—'}
                  </>
                )}
                <span className="text-muted-foreground block text-xs">
                  {c.actorName}, {formatDateTime(c.at)}
                  {c.comment && ` · “${c.comment}”`}
                </span>
              </li>
            ))}
          </ol>
        )}
      </DialogContent>
    </Dialog>
  );
}

/** The per-product tracking tables (brief Phase 2): one table per product, one row per component */
export function ComponentTablesView({ orderId }: { orderId: string }) {
  const tables = useQuery({
    queryKey: ['components', orderId],
    queryFn: ({ signal }) => api.orders.components(orderId, signal),
  });
  const [dialog, setDialog] = useState<{
    productId: string;
    productName: string;
    row: Component | null;
  } | null>(null);
  const [historyRow, setHistoryRow] = useState<Component | null>(null);
  const [selection, setSelection] = useState<string>('original');
  if (tables.isPending) return <ListSkeleton />;
  if (tables.error) return <ErrorState error={tables.error} onRetry={() => tables.refetch()} />;
  const data = tables.data!;
  const revision = data.revisions.find((r) => r.id === selection);
  const products = revision?.products ?? data.products;
  const editable = revision ? revision.editable : data.editable;
  const cell = 'border-b px-3 py-2 align-top whitespace-nowrap';
  const productionDay = data.trackerA ? formatIndiaDate(data.trackerA.since) : '';
  return (
    <section aria-label="Materials record" className="flex min-w-0 flex-col gap-4">
      {data.frozenAt && (
        <>
          <h2 className="text-base font-semibold">Materials · Original and QA revisions</h2>
          <div className="flex flex-wrap gap-2" role="group" aria-label="Original and QA revisions">
            <Button
              size="sm"
              variant={!revision ? 'default' : 'outline'}
              aria-pressed={!revision}
              onClick={() => setSelection('original')}
            >
              Original
            </Button>
            {data.revisions.map((r) => (
              <Button
                key={r.id}
                size="sm"
                variant={r.id === selection ? 'default' : 'outline'}
                aria-pressed={r.id === selection}
                onClick={() => setSelection(r.id)}
              >
                Revision {r.number}
              </Button>
            ))}
          </div>
          {revision ? (
            <div className="bg-card space-y-3 rounded-xl border p-4">
              <h3 className="font-semibold">
                Revision {revision.number} · {TEAM_LABEL[revision.team]} · Whole order
              </h3>
              <p className="text-sm">{revision.reason}</p>
              {data.reworkDays !== null && (
                <p className="text-sm">
                  <strong>Total order rework:</strong> {days(data.reworkDays)} from the first
                  rejection {revision.acceptedAt ? 'to acceptance' : 'so far'}.
                </p>
              )}
              <dl className="grid gap-3 text-sm sm:grid-cols-3">
                {[
                  ['Rejected', qaTime(revision.rejectedAt)],
                  ['Resubmitted', revision.submittedAt ? qaTime(revision.submittedAt) : '—'],
                  [
                    'Production decision',
                    revision.decision === 'RETURNED'
                      ? 'Returned again'
                      : revision.decision === 'CONFIRMED'
                        ? 'Accepted'
                        : '—',
                  ],
                  ['Decision date', revision.decidedAt ? qaTime(revision.decidedAt) : '—'],
                  [
                    'Time with fixing team',
                    revision.fixDays === null ? '—' : days(revision.fixDays),
                  ],
                  [
                    'From this rejection to order acceptance',
                    revision.totalDays === null
                      ? '—'
                      : days(revision.totalDays) +
                        (revision.acceptedAt
                          ? ` · ${qaTime(revision.acceptedAt)}`
                          : ' · not yet accepted'),
                  ],
                ].map(([label, value]) => (
                  <div key={label}>
                    <dt className="text-muted-foreground text-xs">{label}</dt>
                    <dd>{value}</dd>
                  </div>
                ))}
              </dl>
            </div>
          ) : (
            <p className="text-sm">
              Original · frozen when Production QA started on {qaTime(data.frozenAt)}.
            </p>
          )}
        </>
      )}
      {!revision && (
        <p className="text-muted-foreground text-[13px]">
          Production started {clockText(data.trackerA)}. Order started {clockText(data.trackerB)}.
          {data.editable &&
            ' Materials can edit these rows. Production can start once every component has its dates, Challan No. and LR Details.'}
        </p>
      )}
      {products.length === 0 && (
        <EmptyState title="No products yet">Products are listed with the PI.</EmptyState>
      )}
      {products.map((p) => (
        <section
          key={p.id}
          aria-labelledby={`product-${p.id}`}
          className="bg-card rounded-xl border"
        >
          <div className="flex flex-wrap items-center justify-between gap-2 border-b p-4">
            <h3
              id={`product-${p.id}`}
              className="flex flex-wrap items-center gap-2 text-sm font-semibold"
            >
              {p.name}
              <StatusPill tone={p.total > 0 && p.delivered === p.total ? 'green' : 'amber'}>
                {p.delivered} of {p.total} delivered
              </StatusPill>
              {(() => {
                const ready = p.components.filter((c) => c.missing.length === 0).length;
                return (
                  <StatusPill tone={p.total > 0 && ready === p.total ? 'green' : 'grey'}>
                    {ready} of {p.total} ready for Production
                  </StatusPill>
                );
              })()}
            </h3>
            {data.editable && (
              <Button
                size="sm"
                variant="outline"
                onClick={() => setDialog({ productId: p.id, productName: p.name, row: null })}
              >
                <Plus aria-hidden /> Add component
              </Button>
            )}
          </div>
          {p.components.length === 0 ? (
            <p className="text-muted-foreground p-4 text-[13px]">No components yet.</p>
          ) : (
            <div className="relative overflow-x-auto">
              {/* relative: the sr-only header label is absolutely positioned and must be
                  clipped by this box, not widen the whole page (D27, item 6) */}
              <table className="w-full text-[13px] tabular-nums">
                <caption className="sr-only">Components of {p.name}</caption>
                <thead className="bg-surface-subtle text-muted-foreground text-left text-xs">
                  <tr>
                    {[
                      'Sr.',
                      'Prod Name',
                      'Type',
                      'Status',
                      'PO',
                      'Ordering delay',
                      'Delivery time',
                      'PO Qty',
                      'Order Qty',
                      'PO Date',
                      'Dispatch',
                      'Deliver',
                      'LR Details',
                      'Challan No.',
                      'Trident Remark',
                      'TNS Remark',
                      'Notes',
                      '',
                    ].map((h) => (
                      <th
                        key={h}
                        scope="col"
                        className="border-b px-3 py-2 font-medium whitespace-nowrap"
                      >
                        {h || <span className="sr-only">Actions</span>}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {p.components.map((c) => (
                    <tr key={c.id}>
                      <td className={cell}>{c.srNo}</td>
                      <td className={cell + ' font-medium'}>{c.name}</td>
                      <td className={cell}>{TAG_LABEL[c.kind]}</td>
                      <td className={cell}>
                        <span className="flex flex-col items-start gap-1">
                          <StatusPill tone={STATUS_TONE[c.status]}>
                            {COMPONENT_STATUS_LABEL[c.status]}
                          </StatusPill>
                          {c.status !== 'NOT_ORDERED' && c.missing.length > 0 && (
                            <span className="text-status-amber text-xs whitespace-normal">
                              Still needed:{' '}
                              {c.missing.map((f) => COMPONENT_FIELD_LABEL[f]).join(', ')}
                            </span>
                          )}
                        </span>
                      </td>
                      <td className={cell}>
                        {/* The purchase order: opens for Materials, approvers and Admin (D29) */}
                        {c.po ? (
                          <DocumentButtons doc={c.po} size="xs" />
                        ) : c.hasPo ? (
                          <span className="text-muted-foreground">Uploaded</span>
                        ) : (
                          <span className="text-status-amber">Missing</span>
                        )}
                      </td>
                      <td className={cell}>
                        <DayCountCell count={c.orderingDays} since={productionDay} />
                      </td>
                      <td className={cell}>
                        <DayCountCell count={c.deliveryDays} since={c.poDate ?? ''} />
                      </td>
                      <td className={cell}>{c.poQuantity ?? '—'}</td>
                      <td className={cell}>{c.orderQuantity ?? '—'}</td>
                      <td className={cell}>{c.poDate ?? '—'}</td>
                      <td className={cell}>{c.dispatchDate ?? '—'}</td>
                      <td className={cell}>{c.deliverDate ?? '—'}</td>
                      <td className={cell}>{c.lrDetails ?? '—'}</td>
                      <td className={cell}>{c.challanNo ?? '—'}</td>
                      <td className={cell + ' max-w-56 whitespace-normal'}>
                        {c.tridentRemark ?? '—'}
                      </td>
                      <td className={cell + ' max-w-56 whitespace-normal'}>{c.tnsRemark ?? '—'}</td>
                      <td className={cell + ' max-w-64 whitespace-normal'}>
                        {c.note ? (
                          <span className="flex flex-col">
                            <span>{c.note.text}</span>
                            <span className="text-muted-foreground text-xs">
                              {c.note.byName}, {formatDateTime(c.note.at)}
                            </span>
                          </span>
                        ) : (
                          '—'
                        )}
                      </td>
                      <td className={cell + ' text-right'}>
                        <span className="flex justify-end gap-1">
                          {editable && (
                            <Button
                              size="icon"
                              variant="ghost"
                              className="size-8"
                              aria-label={`Edit ${c.name}`}
                              onClick={() =>
                                setDialog({ productId: p.id, productName: p.name, row: c })
                              }
                            >
                              <Pencil aria-hidden />
                            </Button>
                          )}
                          <Button
                            size="icon"
                            variant="ghost"
                            className="size-8"
                            aria-label={`History of ${c.name}`}
                            onClick={() => setHistoryRow(c)}
                          >
                            <History aria-hidden />
                          </Button>
                        </span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      ))}
      {dialog && (
        <ComponentDialog
          key={dialog.row?.id ?? `new-${dialog.productId}`}
          orderId={orderId}
          revisionId={revision?.id}
          productId={dialog.productId}
          productName={dialog.productName}
          row={dialog.row}
          open
          onOpenChange={(o) => !o && setDialog(null)}
        />
      )}
      <HistoryDialog row={historyRow} onClose={() => setHistoryRow(null)} />
    </section>
  );
}
