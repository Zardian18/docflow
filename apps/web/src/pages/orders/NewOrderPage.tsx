import { CURRENT_TEMPLATE } from '@docflow/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { toast } from 'sonner';
import { AsyncCombobox } from '@/components/AsyncCombobox';
import { FileDropzone, type UploadState } from '@/components/FileDropzone';
import { FormError } from '@/components/forms';
import { PageBody, PageHeader } from '@/components/PageHeader';
import { SlotEditor } from '@/components/SlotEditor';
import { emptySlots, slotValueProblems, type SlotValue } from '@/lib/slots';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { api, ApiError, errorMessage } from '@/lib/api';

/**
 * Marketing starts an order (Q2): the buyer and its chain, copied from the buyer's default
 * and changeable for this order only, people and ALL/ANY both (Q61, D27). The CBM step opens
 * for the Creator.
 */
export function NewOrderPage() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [buyer, setBuyer] = useState<{ id: string; label: string } | null>(null);
  const [notes, setNotes] = useState('');
  const [file, setFile] = useState<UploadState>({ kind: 'empty' });
  const [slots, setSlots] = useState<SlotValue[]>(emptySlots());
  const [attempted, setAttempted] = useState(false);

  // The buyer's default chain fills the slots when a buyer is chosen
  const buyerSlots = useQuery({
    queryKey: ['buyer-slots', buyer?.id],
    enabled: Boolean(buyer),
    queryFn: ({ signal }) => api.lookups.buyerSlots(buyer!.id, signal),
  });
  const [loadedFor, setLoadedFor] = useState<string | null>(null);
  if (buyer && buyerSlots.data && loadedFor !== buyer.id) {
    setLoadedFor(buyer.id);
    setSlots(buyerSlots.data.map((s) => ({ slot: s.slot, people: s.people, gate: s.gate })));
  }

  const create = useMutation({
    mutationFn: () =>
      api.orders.create({
        buyerId: buyer!.id,
        notes,
        ...(file.kind === 'done' ? { uploadId: file.uploadId } : {}),
        // Every filled slot is sent, with its ALL/ANY; empty ones fall back to the buyer's,
        // except an optional approver that was removed here, which stays empty (D48)
        slots: slots
          .filter(
            (s) =>
              s.people.length > 0 ||
              (loadedFor === buyer!.id && CURRENT_TEMPLATE.optionalSlots?.includes(s.slot)),
          )
          .map((s) => ({ slot: s.slot, employeeIds: s.people.map((p) => p.id), gate: s.gate })),
      }),
    onSuccess: ({ id }) => {
      queryClient.invalidateQueries({ queryKey: ['orders'] });
      queryClient.invalidateQueries({ queryKey: ['work'] });
      toast.success('Order created. The CBM step is now with the Creator.');
      navigate(`/orders/${id}`);
    },
  });
  const serverProblems =
    create.error instanceof ApiError && create.error.code === 'INVALID_SLOTS'
      ? ((create.error.details as { slots?: Record<string, string> })?.slots ?? {})
      : {};
  // A chosen file is never dropped silently: it uploads, or is removed, before the order starts
  const fileReady = file.kind === 'empty' || file.kind === 'done';
  const problems = { ...slotValueProblems(slots, false), ...serverProblems };

  return (
    <>
      <PageHeader
        title="New Order"
        description="Start an export order: the buyer and who works on it"
      />
      <PageBody>
        <form
          noValidate
          className="flex max-w-3xl flex-col gap-6"
          onSubmit={(e) => {
            e.preventDefault();
            setAttempted(true);
            if (buyer && fileReady) create.mutate();
          }}
        >
          <FormError message={create.error ? errorMessage(create.error) : undefined} />
          <section
            className="bg-card flex flex-col gap-4 rounded-xl border p-4 sm:p-5"
            aria-labelledby="order-basics"
          >
            <h2 id="order-basics" className="text-sm font-semibold">
              Buyer
            </h2>
            <div className="flex flex-col gap-1.5 sm:max-w-sm">
              <AsyncCombobox
                label="Buyer"
                anyLabel="Choose a buyer"
                placeholder="Search buyers"
                queryKey="new-order-buyers"
                value={buyer}
                search={async (q, signal) =>
                  (await api.lookups.buyers(q, signal, true)).map((b) => ({
                    id: b.id,
                    label: b.name,
                    hint: [b.code, b.country].filter(Boolean).join(' · ') || undefined,
                  }))
                }
                onChange={(o) => {
                  setBuyer(o ? { id: o.id, label: o.label } : null);
                  setSlots(emptySlots());
                  setLoadedFor(null);
                }}
              />
              {attempted && !buyer && <p className="text-destructive text-xs">Choose a buyer</p>}
              <p className="text-muted-foreground text-xs">
                You see the buyers whose chain you’re in. Missing one?{' '}
                <Link to="/admin/buyers/new" className="text-primary hover:underline">
                  Add it in Buyers
                </Link>
                .
              </p>
            </div>
          </section>

          <section
            className="bg-card flex flex-col gap-4 rounded-xl border p-4 sm:p-5"
            aria-labelledby="order-brief"
          >
            <div>
              <h2 id="order-brief" className="text-sm font-semibold">
                For the Creator (optional)
              </h2>
              <p className="text-muted-foreground mt-1 text-[13px]">
                The Creator gets the document and the note with the CBM step.
              </p>
            </div>
            <div className="flex flex-col gap-1.5">
              <FileDropzone
                compact
                label="Attach a document, or drop it here"
                state={file}
                onChange={setFile}
              />
              {attempted && !fileReady && (
                <p className="text-destructive text-xs">
                  {file.kind === 'uploading'
                    ? 'Wait for the upload to finish.'
                    : 'The document didn’t upload. Try again or choose another file.'}
                </p>
              )}
              {file.kind === 'error' && (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="self-start"
                  onClick={() => setFile({ kind: 'empty' })}
                >
                  Continue without a document
                </Button>
              )}
            </div>
            <div className="flex flex-col gap-1.5">
              <Label
                htmlFor="order-notes"
                className="text-muted-foreground text-[13px] font-normal"
              >
                Note
              </Label>
              <Textarea
                id="order-notes"
                rows={3}
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                maxLength={2000}
              />
            </div>
          </section>

          <section
            className="bg-card flex flex-col gap-4 rounded-xl border p-4 sm:p-5"
            aria-labelledby="order-people"
          >
            <div>
              <h2 id="order-people" className="text-sm font-semibold">
                Chain for this order
              </h2>
              <p className="text-muted-foreground mt-1 text-[13px]">
                Filled in from the buyer’s default chain. Add or remove approvers and choose whether
                all of them must approve or any one is enough; this changes this order only.
                Approver 1 is required; without an Approver 2, the order moves on after Approver 1.
                If nobody is named as Marketing, you are.
              </p>
            </div>
            <SlotEditor value={slots} onChange={setSlots} showGates problems={problems} />
          </section>

          <div className="flex gap-2">
            <Button type="submit" disabled={create.isPending}>
              {create.isPending ? 'Creating…' : 'Create order'}
            </Button>
            <Button type="button" variant="outline" onClick={() => navigate(-1)}>
              Cancel
            </Button>
          </div>
        </form>
      </PageBody>
    </>
  );
}
