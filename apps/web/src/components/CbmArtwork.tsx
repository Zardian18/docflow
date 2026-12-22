import { viewableInline } from '@docflow/shared';
import { useState } from 'react';
import { workPollInterval } from '@/lib/work-arrivals';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { FileDropzone, type UploadState } from '@/components/FileDropzone';
import { waitedFor } from '@/lib/labels';
import { openArtworkFile } from '@/lib/documents';
import { api, ApiError, errorMessage, type Artwork } from '@/lib/api';
const labels: Record<string, string> = {
  ASK: 'Ask Creator for clarification',
  ANSWER: 'Reply to Design',
  SUBMIT: 'Send set to Regulation',
  APPROVE: 'Approve set for Creator',
  RETURN: 'Return to Design',
  ACCEPT: 'Accept artwork set',
};
const states: Record<string, string> = {
  DESIGN: 'With Design',
  REGULATION: 'Regulation review',
  CLARIFY: 'Creator clarification',
  CREATOR: 'Creator review',
  ACCEPTED: 'Accepted',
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
      aria-label={row.productName}
      className="min-w-0 space-y-3 rounded-lg border p-4 text-sm wrap-anywhere"
    >
      <h3 className="font-semibold">
        {row.productName} · {states[row.state]}
      </h3>
      {row.brief && <p className="whitespace-pre-wrap">{row.brief}</p>}
      <FileList
        row={row}
        files={row.files.filter((f) => f.version === 0)}
        // Named as the Creator's own files, whatever a file happens to be called (D50)
        label={`Sent by the Creator${requestedBy ? `, ${requestedBy},` : ''} with this request`}
      />
      <FileList row={row} files={row.files.filter((f) => f.version > 0)} label="Artwork sets" />
      {row.history.map((e, i) => (
        <p key={i} className="text-muted-foreground">
          {e.actor} · {labels[e.details.action] ?? 'Requested artwork'}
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
                  setFields((old) => old.map((v, k) => (k === i ? { ...v, upload } : v)))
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
export function CbmArtwork({
  orderId,
  create,
  only,
}: {
  orderId: string;
  create?: string | null;
  only?: string;
}) {
  const [name, setName] = useState(''),
    [brief, setBrief] = useState(''),
    [attachments, setAttachments] = useState(() => [emptyAttachment()]);
  const uploadIds = attachments.flatMap((a) =>
    a.upload.kind === 'done' ? [a.upload.uploadId] : [],
  );
  // An empty row is fine (documents are optional); an unfinished or failed one is not dropped
  const uploadsSettled = attachments.every(
    (a) => a.upload.kind === 'done' || a.upload.kind === 'empty',
  );
  const refresh = useRefresh();
  const rows = useQuery({
    queryKey: ['artwork', orderId],
    queryFn: ({ signal }) => api.artwork.list(orderId, signal),
    retry: false,
  });
  const add = useMutation({
    mutationFn: () => api.artwork.create(orderId, name, brief, create!, uploadIds),
    onSuccess: async () => {
      setName('');
      setBrief('');
      setAttachments([emptyAttachment()]);
      await refresh();
    },
  });
  if (rows.error) {
    return rows.error instanceof ApiError && rows.error.status === 404 ? null : (
      <p role="alert">{errorMessage(rows.error)}</p>
    );
  }
  if (!rows.data || (!create && !rows.data.length)) return null;
  return (
    <section
      aria-label="New-product artwork"
      className="bg-card mb-4 grid min-w-0 gap-3 rounded-xl border p-4"
    >
      <h2 className="font-semibold">New-product artwork</h2>
      {create && (
        <>
          <p className="text-muted-foreground text-sm">
            Request artwork only for a new product. Every requested set must be accepted before
            sending the CBM.
          </p>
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
                    setAttachments((old) =>
                      old.map((x) => (x.key === a.key ? { ...x, upload } : x)),
                    )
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
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => setAttachments([emptyAttachment()])}
                  >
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
          <Button
            disabled={!name.trim() || !uploadsSettled || add.isPending}
            onClick={() => add.mutate()}
          >
            Request artwork
          </Button>
          {add.error && <p role="alert">{errorMessage(add.error)}</p>}
        </>
      )}
      {rows.data
        .filter((r) => !only || r.id === only)
        .map((r) => (
          <RequestCard key={`${r.id}:${r.revision}`} row={r} />
        ))}
    </section>
  );
}
export function ArtworkQueue({ cover = false }: { cover?: boolean }) {
  const q = useQuery({
    queryKey: ['artwork', 'queue', cover],
    refetchInterval: workPollInterval,
    queryFn: ({ signal }) => api.artwork.queue(cover, signal),
  });
  return (
    <>
      {q.data?.map((r) => (
        <details key={r.requestId} className="bg-card mb-3 min-w-0 rounded-xl border p-3">
          <summary className="cursor-pointer font-medium wrap-anywhere">
            Artwork · {r.productName} · {r.ref}
            {r.documents > 0 &&
              ` · ${r.documents} ${r.documents === 1 ? 'document' : 'documents'} from the Creator`}
            {r.since && ` · waiting ${waitedFor(r.since)}`}
          </summary>
          <CbmArtwork orderId={r.orderId} only={r.requestId} />
        </details>
      ))}
    </>
  );
}
