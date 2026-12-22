import { viewableInline } from '@docflow/shared';
import { useEffect, useState, type ReactNode } from 'react';
import { useLocation } from 'react-router';
import { PageBody, PageHeader } from '@/components/PageHeader';
import { ListSkeleton } from '@/components/States';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { FileDropzone, type UploadState } from '@/components/FileDropzone';
import { PHASE_LABEL, waitedFor } from '@/lib/labels';
import { openArtworkFile } from '@/lib/documents';
import { api, ApiError, errorMessage, type Artwork } from '@/lib/api';
const labels: Record<string, string> = {
  ASK: 'Ask Creator for clarification',
  ANSWER: 'Reply to Design',
  SUBMIT: 'Send to the Creator',
  RETURN: 'Ask Design for changes',
};
/** What each step reads like once it has happened */
const happened: Record<string, string> = {
  REQUEST: 'Requested artwork',
  ASK: 'Asked the Creator',
  ANSWER: 'Replied to Design',
  SUBMIT: 'Sent the artwork',
  RETURN: 'Asked for changes',
  APPROVE: 'Approved the artwork',
  ACCEPT: 'Sent the CBM with this artwork',
};
const states: Record<string, string> = {
  DESIGN: 'With Design',
  CLARIFY: 'Design asked a question',
  CREATOR: 'Back with the Creator',
  ACCEPTED: 'Done',
};
function useRefresh() {
  const q = useQueryClient();
  return async () => {
    await Promise.all(
      ['artwork', 'order', 'order-timeline', 'work'].map((k) =>
        q.invalidateQueries({ queryKey: [k] }),
      ),
    );
  };
}
type ArtworkFile = Artwork['files'][number];
function FileList({ row, files, label }: { row: Artwork; files: ArtworkFile[]; label: string }) {
  if (!files.length) return null;
  return (
    <div>
      <p className="text-muted-foreground text-xs font-medium">{label}</p>
      <ul aria-label={label} className="mt-1 space-y-1">
        {files.map((f) => (
          <li key={f.id}>
            {f.version > 0 ? `Set ${f.version} · ${f.documentName} · ` : 'Creator’s document · '}
            {f.fileName}{' '}
            <span className="inline-flex gap-1 align-middle">
              {viewableInline(f.fileMime) && (
                <Button
                  variant="outline"
                  size="sm"
                  aria-label={`View ${f.documentName}`}
                  onClick={() => void openArtworkFile(row.orderId, row.id, f.id, 'view')}
                >
                  View
                </Button>
              )}
              <Button
                variant="outline"
                size="sm"
                aria-label={`Download ${f.documentName}`}
                onClick={() => void openArtworkFile(row.orderId, row.id, f.id, 'download')}
              >
                Download
              </Button>
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}
const emptyAttachment = () => ({
  key: crypto.randomUUID(),
  upload: { kind: 'empty' } as UploadState,
});
function RequestCard({ row }: { row: Artwork }) {
  const [comment, setComment] = useState('');
  const [fields, setFields] = useState<{ name: string; upload: UploadState }[]>([
    { name: '', upload: { kind: 'empty' } },
  ]);
  const refresh = useRefresh();
  const [cover, setCover] = useState(false);
  const actions = cover ? row.coverActions : row.actions;
  const since = row.history.at(-1)?.at;
  const out = row.state === 'DESIGN' || row.state === 'CLARIFY';
  const requestedBy = row.history.find((e) => e.details.action === 'REQUEST')?.actor;
  const work = useMutation({
    mutationFn: (action: string) =>
      api.artwork.act(
        row,
        action,
        comment,
        action === 'SUBMIT'
          ? fields.flatMap((f) =>
              f.upload.kind === 'done'
                ? [{ uploadId: f.upload.uploadId, documentName: f.name }]
                : [],
            )
          : [],
      ),
    onSuccess: refresh,
  });
  return (
    <article
      id={`task-${row.id}`}
      aria-label={row.productName}
      className="min-w-0 scroll-mt-24 space-y-3 rounded-lg border p-4 text-sm wrap-anywhere"
    >
      <h3 className="font-semibold">
        {row.productName} · {states[row.state]}
        {out && since && (
          <span className="text-status-amber text-xs font-medium"> · for {waitedFor(since)}</span>
        )}
      </h3>
      {row.brief && <p className="whitespace-pre-wrap">{row.brief}</p>}
      <FileList
        row={row}
        files={row.files.filter((f) => f.version === 0)}
        // Named as the Creator's own files, whatever a file happens to be called (D50)
        label={`Sent by the Creator${requestedBy ? `, ${requestedBy},` : ''} with this request`}
      />
      <FileList
        row={row}
        files={row.files.filter((f) => f.version > 0)}
        label="Artwork from Design"
      />
      {row.history.map((e, i) => (
        <p key={i} className="text-muted-foreground">
          {e.actor} · {happened[e.details.action] ?? e.details.action}
          {e.comment && `: ${e.comment}`}
        </p>
      ))}
      {!!row.coverActions.length && (
        <Button variant="outline" onClick={() => setCover(!cover)}>
          {cover ? 'Close optional cover' : 'Cover this assignment'}
        </Button>
      )}
      {actions.includes('SUBMIT') && (
        <>
          {fields.map((f, i) => (
            <div key={i} className="space-y-2">
              <label>
                Document name {i + 1}
                <Input
                  value={f.name}
                  onChange={(e) =>
                    setFields((old) =>
                      old.map((v, k) => (k === i ? { ...v, name: e.target.value } : v)),
                    )
                  }
                />
              </label>
              <FileDropzone
                anyType
                compact
                state={f.upload}
                onChange={(upload) =>
                  // Named after the file unless they type a name of their own
                  setFields((old) =>
                    old.map((v, k) =>
                      k === i
                        ? {
                            name: v.name || (upload.kind === 'done' ? upload.file.name : ''),
                            upload,
                          }
                        : v,
                    ),
                  )
                }
              />
            </div>
          ))}
          <Button
            variant="outline"
            onClick={() => setFields([...fields, { name: '', upload: { kind: 'empty' } }])}
          >
            Add another file
          </Button>
        </>
      )}
      {!!actions.length && (
        <label className="block">
          Comment or reason
          <Textarea value={comment} onChange={(e) => setComment(e.target.value)} />
        </label>
      )}
      <div className="flex flex-wrap gap-2">
        {actions.map((a) => (
          <Button
            key={a}
            disabled={
              work.isPending ||
              (['ASK', 'RETURN', 'ANSWER'].includes(a) && !comment.trim()) ||
              (a === 'SUBMIT' && fields.some((f) => !f.name.trim() || f.upload.kind !== 'done'))
            }
            onClick={() => work.mutate(a)}
          >
            {labels[a]}
          </Button>
        ))}
      </div>
      {work.error && <p role="alert">{errorMessage(work.error)}</p>}
    </article>
  );
}
/**
 * Phase 1 artwork inside the chain's CBM step (D53): the requests, with what the Creator sent
 * and what Design sent back, and for the Creator a form to ask for more.
 */
export function CbmArtwork({ orderId, create }: { orderId: string; create?: string | null }) {
  const [asking, setAsking] = useState(false);
  const rows = useArtwork(orderId);
  if (rows.error) {
    return rows.error instanceof ApiError && rows.error.status === 404 ? null : (
      <p role="alert">{errorMessage(rows.error)}</p>
    );
  }
  if (!rows.data || (!create && !rows.data.length)) return null;
  return (
    <section
      id="cbm-artwork"
      aria-label="Artwork"
      className="grid min-w-0 scroll-mt-24 gap-3 sm:pl-8"
    >
      {rows.data.map((r) => (
        <RequestCard key={`${r.id}:${r.revision}`} row={r} />
      ))}
      {create &&
        (asking ? (
          <RequestForm orderId={orderId} preparation={create} onClose={() => setAsking(false)} />
        ) : (
          <Button variant="outline" className="justify-self-start" onClick={() => setAsking(true)}>
            Request artwork from Design
          </Button>
        ))}
    </section>
  );
}

function useArtwork(orderId: string) {
  return useQuery({
    queryKey: ['artwork', orderId],
    queryFn: ({ signal }) => api.artwork.list(orderId, signal),
    retry: false,
  });
}

/**
 * All that Design can open of an order in Phase 1 (D53): the place in the chain where their
 * artwork request sits. The API refuses them the rest until Phase 2.
 */
export function DesignRequestPage({ orderId, notFound }: { orderId: string; notFound: ReactNode }) {
  const rows = useArtwork(orderId);
  const { hash } = useLocation();
  useEffect(() => {
    if (rows.data && hash.startsWith('#task-'))
      document.getElementById(hash.slice(1))?.scrollIntoView({ block: 'center' });
  }, [rows.data, hash]);
  if (rows.isPending) {
    return (
      <PageBody>
        <ListSkeleton />
      </PageBody>
    );
  }
  if (!rows.data?.length) return notFound;
  return (
    <>
      <PageHeader title={rows.data[0]!.ref} description={PHASE_LABEL[1]} />
      <PageBody>
        <section aria-labelledby="phase-1" className="bg-card rounded-xl border p-4 sm:p-5">
          <h3 id="phase-1" className="mb-4 text-sm font-semibold">
            {PHASE_LABEL[1]}
          </h3>
          <div className="flex flex-col gap-3">
            <p className="text-[13px] font-semibold">Artwork requested by the Creator</p>
            {rows.data.map((r) => (
              <RequestCard key={`${r.id}:${r.revision}`} row={r} />
            ))}
          </div>
        </section>
        <p className="text-muted-foreground mt-4 text-[13px]">
          The rest of this order opens to you in Phase 2, when your work on it starts.
        </p>
      </PageBody>
    </>
  );
}

function RequestForm({
  orderId,
  preparation,
  onClose,
}: {
  orderId: string;
  preparation: string;
  onClose: () => void;
}) {
  const [name, setName] = useState('');
  const [brief, setBrief] = useState('');
  const [attachments, setAttachments] = useState(() => [emptyAttachment()]);
  const uploadIds = attachments.flatMap((a) =>
    a.upload.kind === 'done' ? [a.upload.uploadId] : [],
  );
  // An empty row is fine (documents are optional); an unfinished or failed one is not dropped
  const uploadsSettled = attachments.every(
    (a) => a.upload.kind === 'done' || a.upload.kind === 'empty',
  );
  const refresh = useRefresh();
  const add = useMutation({
    mutationFn: () => api.artwork.create(orderId, name, brief, preparation, uploadIds),
    onSuccess: async () => {
      await refresh();
      onClose();
    },
  });
  return (
    <div
      role="group"
      aria-label="Request artwork from Design"
      className="grid min-w-0 gap-3 rounded-lg border p-4 text-sm"
    >
      <label>
        Title
        <Input value={name} onChange={(e) => setName(e.target.value)} />
      </label>
      <label>
        Message (optional)
        <Textarea value={brief} onChange={(e) => setBrief(e.target.value)} />
      </label>
      <div role="group" aria-label="Documents for Design" className="space-y-2">
        <p>Documents for Design (optional)</p>
        <p className="text-muted-foreground text-sm">
          Design sees these with the request, and no other document of this order.
        </p>
        {attachments.map((a, i) => (
          <div key={a.key} className="space-y-1">
            <FileDropzone
              anyType
              compact
              label="Attach a document, or drop it here"
              state={a.upload}
              onChange={(upload) =>
                setAttachments((old) => old.map((x) => (x.key === a.key ? { ...x, upload } : x)))
              }
            />
            {a.upload.kind !== 'uploading' && attachments.length > 1 && (
              <Button
                variant="ghost"
                size="sm"
                onClick={() => setAttachments((old) => old.filter((x) => x.key !== a.key))}
              >
                Remove document {i + 1}
              </Button>
            )}
            {a.upload.kind === 'error' && attachments.length === 1 && (
              <Button variant="ghost" size="sm" onClick={() => setAttachments([emptyAttachment()])}>
                Continue without it
              </Button>
            )}
          </div>
        ))}
        {attachments.length < 20 && attachments.every((a) => a.upload.kind !== 'empty') && (
          <Button
            variant="outline"
            onClick={() => setAttachments((old) => [...old, emptyAttachment()])}
          >
            Add another document
          </Button>
        )}
      </div>
      <div className="flex flex-wrap gap-2">
        <Button
          disabled={!name.trim() || !uploadsSettled || add.isPending}
          onClick={() => add.mutate()}
        >
          Request artwork
        </Button>
        <Button variant="outline" onClick={onClose}>
          Cancel
        </Button>
      </div>
      {add.error && <p role="alert">{errorMessage(add.error)}</p>}
    </div>
  );
}
