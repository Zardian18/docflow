import {
  DOC_KIND_LABEL,
  findTemplate,
  slotLabel,
  type OrderDetail,
  type Slot,
} from '@docflow/shared';
import { useMutation, useQuery } from '@tanstack/react-query';
import { ArrowLeft, Pencil } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Link, useLocation, useParams, useSearchParams } from 'react-router';
import { toast } from 'sonner';
import { ArtworkWaits } from '@/components/ArtworkWaits';
import { CbmArtwork, DesignRequestPage } from '@/components/CbmArtwork';
import { ArtworkFileButtons, DocumentButtons } from '@/components/DocumentButtons';
import { PrivateBadge } from '@/components/PrivateBadge';
import { Phase3Clock } from '@/components/Phase3Clock';
import { FormError } from '@/components/forms';
import { PageBody, PageHeader } from '@/components/PageHeader';
import { ErrorState, ListSkeleton } from '@/components/States';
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
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { api, ApiError, errorMessage } from '@/lib/api';
import { useMe } from '@/lib/auth';
import { useRefreshOrder } from '@/lib/refresh';
import { formatAmount, formatDateTime, formatFileSize } from '@/lib/format';
import { clockText, ORDER_TONE, orderStatusLabel, PHASE_LABEL } from '@/lib/labels';
import { cn } from '@/lib/utils';
import { ChainView } from './ChainView';
import { ComponentTablesView } from './ComponentTablesView';
import { ChangeSlotDialog, RenameOrderDialog } from './OrderEditDialogs';
import { MarketingUpdateCard } from './MarketingUpdateCard';
import { OrderHistory } from './OrderHistory';
import { TaskActionCard } from './TaskActionCard';

type Tab = 'chain' | 'materials' | 'history' | 'details';

function CancelDialog({
  order,
  open,
  onOpenChange,
}: {
  order: OrderDetail;
  open: boolean;
  onOpenChange: (o: boolean) => void;
}) {
  const [reason, setReason] = useState('');
  const refresh = useRefreshOrder(order.id, ['order', 'work', 'orders']);
  const cancel = useMutation({
    mutationFn: () => api.orders.cancel(order.id, reason),
    onSuccess: () => {
      toast.success(`${order.ref} cancelled`);
      void refresh();
      onOpenChange(false);
    },
  });
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Cancel {order.ref}?</DialogTitle>
          <DialogDescription>
            Every open step stops. The order and its history stay readable.
          </DialogDescription>
        </DialogHeader>
        <FormError message={cancel.error ? errorMessage(cancel.error) : undefined} />
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="cancel-reason" className="text-muted-foreground text-[13px] font-normal">
            Reason (required)
          </Label>
          <Textarea
            id="cancel-reason"
            rows={3}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
          />
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Keep the order
          </Button>
          <Button
            variant="destructive"
            disabled={!reason.trim() || cancel.isPending}
            onClick={() => cancel.mutate()}
          >
            {cancel.isPending ? 'Cancelling…' : 'Cancel order'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function Details({ order }: { order: OrderDetail }) {
  const [cancelOpen, setCancelOpen] = useState(false);
  const [renameOpen, setRenameOpen] = useState(false);
  const [changing, setChanging] = useState<Slot | null>(null);
  const template = findTemplate(order.templateKey, order.templateVersion);
  return (
    <div className="grid gap-4 lg:grid-cols-2">
      <section className="bg-card rounded-xl border p-4 sm:p-5" aria-labelledby="named-people">
        <h3 id="named-people" className="mb-1 text-sm font-semibold">
          Chain for this order
        </h3>
        {order.editableSlots.length > 0 && (
          <p className="text-muted-foreground mb-3 text-xs">
            You can change an approval until it starts. Changes apply to this order only.
          </p>
        )}
        <dl className="mt-2 grid grid-cols-[minmax(0,10rem)_minmax(0,1fr)] gap-x-3 gap-y-2 text-[13px]">
          {order.slots.map((s) => (
            <div key={s.slot} className="contents">
              <dt className="text-muted-foreground">{slotLabel(template, s.slot)}</dt>
              <dd className="flex min-w-0 flex-wrap items-start justify-between gap-x-2">
                <span className="min-w-0">
                  {s.people.map((p) => p.name).join(', ') ||
                    (template.optionalSlots?.includes(s.slot) ? 'None (skipped)' : '—')}
                  {s.gate && s.people.length > 1 && (
                    <span className="text-muted-foreground">
                      {' '}
                      · {s.gate === 'ALL' ? 'all must approve' : 'any one is enough'}
                    </span>
                  )}
                </span>
                {order.editableSlots.includes(s.slot) && (
                  <Button
                    size="sm"
                    variant="ghost"
                    className="-my-1 h-7 px-2"
                    aria-label={`Change ${slotLabel(template, s.slot)}`}
                    onClick={() => setChanging(s.slot)}
                  >
                    <Pencil aria-hidden /> Change
                  </Button>
                )}
              </dd>
            </div>
          ))}
        </dl>
      </section>
      <section className="bg-card rounded-xl border p-4 sm:p-5" aria-labelledby="order-docs">
        <h3 id="order-docs" className="mb-3 text-sm font-semibold">
          Documents you can open
        </h3>
        {order.documents.length === 0 && order.artworkFiles.length === 0 ? (
          <p className="text-muted-foreground text-[13px]">None yet.</p>
        ) : (
          <ul className="flex flex-col gap-2 text-[13px]">
            {order.artworkFiles.map((f) => (
              <li key={f.id} className="flex flex-wrap items-center justify-between gap-2">
                <span className="min-w-0">
                  <b className="font-medium wrap-anywhere">
                    {f.documentName} · Set {f.setNumber}
                  </b>{' '}
                  · <span className="break-all">{f.fileName}</span>
                  <span className="text-muted-foreground block text-xs">
                    Artwork for {f.productName} · {formatFileSize(f.fileSize)}
                  </span>
                </span>
                <ArtworkFileButtons orderId={order.id} file={f} />
              </li>
            ))}
            {[...order.documents].reverse().map((d) => (
              <li key={d.id} className="flex flex-wrap items-center justify-between gap-2">
                <span className="min-w-0">
                  <b className="font-medium wrap-anywhere">
                    {d.isFinalCbm ? 'Final CBM' : (d.documentName ?? DOC_KIND_LABEL[d.kind])}
                    {d.setNumber && ` · Set ${d.setNumber}`}
                  </b>{' '}
                  · <span className="break-all">{d.fileName}</span>
                  <span className="text-muted-foreground block text-xs">
                    {formatFileSize(d.fileSize)} · {d.uploadedByName},{' '}
                    {formatDateTime(d.uploadedAt)}
                  </span>
                  {d.privateTo && <PrivateBadge to={d.privateTo} />}
                </span>
                <DocumentButtons doc={d} />
              </li>
            ))}
          </ul>
        )}
      </section>
      {order.payments.length > 0 && (
        <section className="bg-card rounded-xl border p-4 sm:p-5" aria-labelledby="order-payments">
          <h3 id="order-payments" className="mb-3 text-sm font-semibold">
            Payments verified by Accounts
          </h3>
          <ul className="flex flex-col gap-2 text-[13px]">
            {order.payments.map((p) => (
              <li key={p.id}>
                <b className="font-medium">
                  {p.kind === 'ADVANCE' ? 'Advance' : 'Remaining payment'}
                </b>
                : {formatAmount(p.amount, p.currency)}, received {p.receivedOn}
                {p.reference && ` · ref ${p.reference}`}
                <span className="text-muted-foreground block text-xs">
                  Verified by {p.verifiedByName}, {formatDateTime(p.verifiedAt)}
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}
      <section className="bg-card rounded-xl border p-4 sm:p-5" aria-labelledby="order-about">
        <h3 id="order-about" className="mb-3 text-sm font-semibold">
          About this order
        </h3>
        <dl className="grid grid-cols-[minmax(0,10rem)_minmax(0,1fr)] gap-x-3 gap-y-2 text-[13px]">
          <dt className="text-muted-foreground">Order number</dt>
          <dd className="flex flex-wrap items-start justify-between gap-x-2">
            <span className="font-medium">{order.ref}</span>
            {order.canRename && (
              <Button
                size="sm"
                variant="ghost"
                className="-my-1 h-7 px-2"
                onClick={() => setRenameOpen(true)}
              >
                <Pencil aria-hidden /> Change
              </Button>
            )}
          </dd>
          <dt className="text-muted-foreground">Created</dt>
          <dd>
            {formatDateTime(order.createdAt)} by {order.createdByName}
          </dd>
          <dt className="text-muted-foreground">Note from Marketing</dt>
          <dd className="whitespace-pre-wrap">{order.notes ?? '—'}</dd>
          <dt className="text-muted-foreground">Workflow</dt>
          <dd>Version {order.templateVersion}</dd>
          {order.cancelReason && (
            <>
              <dt className="text-muted-foreground">Cancelled</dt>
              <dd>{order.cancelReason}</dd>
            </>
          )}
        </dl>
        {order.canCancel && (
          <Button variant="outline" className="mt-4" onClick={() => setCancelOpen(true)}>
            Cancel order…
          </Button>
        )}
      </section>
      <CancelDialog order={order} open={cancelOpen} onOpenChange={setCancelOpen} />
      {renameOpen && (
        <RenameOrderDialog order={order} open={renameOpen} onOpenChange={setRenameOpen} />
      )}
      {changing && (
        <ChangeSlotDialog order={order} slot={changing} onClose={() => setChanging(null)} />
      )}
    </div>
  );
}

/** One order: what waits for you, the live chain, the material tables and the history */
export function OrderPage() {
  const { id } = useParams<{ id: string }>();
  const location = useLocation();
  const [params, setParams] = useSearchParams();
  const me = useMe().data;
  const tab = (
    ['chain', 'materials', 'history', 'details'].includes(params.get('tab') ?? '')
      ? params.get('tab')
      : 'chain'
  ) as Tab;
  const order = useQuery({
    queryKey: ['order', id],
    queryFn: ({ signal }) => api.orders.get(id!, signal),
    refetchOnWindowFocus: true,
  });
  // Coming from a dashboard row (#task-…): scroll to that step once it has rendered
  useEffect(() => {
    if (order.data && location.hash.startsWith('#task-')) {
      document.getElementById(location.hash.slice(1))?.scrollIntoView({ block: 'center' });
    }
  }, [order.data, location.hash]);

  if (order.isPending) {
    return (
      <PageBody>
        <ListSkeleton />
      </PageBody>
    );
  }
  if (order.error) {
    const problem = (
      <PageBody>
        <ErrorState error={order.error} onRetry={() => order.refetch()} />
      </PageBody>
    );
    // In Phase 1 an order is closed to Design, apart from the artwork asked of them (D53)
    const closed = order.error instanceof ApiError && order.error.status === 404;
    if (closed && me?.teams.includes('DESIGN'))
      return <DesignRequestPage orderId={id!} notFound={problem} />;
    return problem;
  }
  const o = order.data!;
  const template = findTemplate(o.templateKey, o.templateVersion);
  const mine = o.tasks.filter((t) => t.actions.length > 0 && !t.coverToken);
  const cover = o.tasks.filter((t) => t.coverToken);
  const tabs: Array<{ key: Tab; label: string }> = [
    { key: 'chain', label: 'Chain' },
    ...(o.canSeeComponents ? [{ key: 'materials' as const, label: 'Materials' }] : []),
    { key: 'history', label: 'History' },
    { key: 'details', label: 'Details' },
  ];

  return (
    <>
      <PageHeader
        title={`${o.ref} · ${o.buyerName}`}
        description={o.status === 'ACTIVE' ? PHASE_LABEL[o.phase] : orderStatusLabel(o.status)}
        actions={
          <Button asChild variant="outline">
            <Link to="/orders">
              <ArrowLeft aria-hidden /> All orders
            </Link>
          </Button>
        }
      />
      <PageBody>
        <div className="mb-4 grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
          <div className="bg-card rounded-xl border px-4 py-3">
            <p className="text-muted-foreground text-xs">Status</p>
            <p className="mt-1">
              <StatusPill tone={ORDER_TONE[o.status]}>{orderStatusLabel(o.status)}</StatusPill>
            </p>
            {o.artwork.length > 0 && (
              <div className="mt-2">
                <ArtworkWaits waits={o.artwork} />
              </div>
            )}
            {o.current.length > 0 && (
              <p className="text-muted-foreground mt-1 text-xs">Now: {o.current.join(', ')}</p>
            )}
          </div>
          <div className="bg-card rounded-xl border px-4 py-3">
            <p className="text-muted-foreground text-xs">Since the buyer confirmed the CBM</p>
            <p className="mt-1 text-sm font-semibold">{clockText(o.trackerB)}</p>
          </div>
          <div className="bg-card rounded-xl border px-4 py-3">
            <p className="text-muted-foreground text-xs">Since production started</p>
            <p className="mt-1 text-sm font-semibold">{clockText(o.trackerA)}</p>
          </div>
          <div className="bg-card rounded-xl border px-4 py-3">
            <p className="text-muted-foreground text-xs">Phase 3 elapsed</p>
            <div className="mt-1 text-sm">
              <Phase3Clock tracker={o.phase3Tracker} />
            </div>
          </div>
        </div>

        <div
          role="tablist"
          aria-label="Order sections"
          className="bg-card -mx-4 mb-4 flex flex-wrap border-b px-2 sm:mx-0 sm:rounded-t-lg"
        >
          {tabs.map((t) => (
            <button
              key={t.key}
              type="button"
              role="tab"
              aria-selected={tab === t.key}
              onClick={() => setParams(t.key === 'chain' ? {} : { tab: t.key }, { replace: true })}
              className={cn(
                '-mb-px border-b-2 px-3 py-3 text-[13px] whitespace-nowrap sm:px-4 sm:text-sm',
                tab === t.key
                  ? 'border-primary text-primary font-medium'
                  : 'text-muted-foreground hover:text-foreground border-transparent',
              )}
            >
              {t.label}
            </button>
          ))}
        </div>

        {tab === 'chain' && (
          <div className="flex flex-col gap-6">
            {[
              { label: 'Waiting for you', tasks: mine },
              { label: 'Optional cover', tasks: cover },
            ].map(
              ({ label, tasks }) =>
                tasks.length > 0 && (
                  <div key={label} className="flex flex-col gap-3">
                    <h2 className="text-sm font-semibold">{label}</h2>
                    {tasks.map((t) => (
                      <TaskActionCard
                        key={`${t.id}-${t.side}-${t.run}-${t.coverToken ?? ''}`}
                        order={o}
                        task={t}
                        template={template}
                      />
                    ))}
                  </div>
                ),
            )}
            {o.canPostMarketingUpdate && <MarketingUpdateCard key={o.id} orderId={o.id} />}
            {o.phase >= 2 && <OrderHistory order={o} template={template} marketingOnly />}
            <ChainView
              order={o}
              template={template}
              artwork={
                o.canSeeArtwork && (
                  <CbmArtwork
                    orderId={o.id}
                    create={
                      mine.find(
                        (t) =>
                          t.stepKey === template.artworkPreparation?.parent &&
                          t.side === 'SUBMITTER',
                      )?.waitingSince
                    }
                  />
                )
              }
            />
          </div>
        )}
        {tab === 'materials' && <ComponentTablesView orderId={o.id} />}
        {tab === 'history' && <OrderHistory order={o} template={template} />}
        {tab === 'details' && <Details order={o} />}
      </PageBody>
    </>
  );
}
