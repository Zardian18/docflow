import { useState } from 'react';
import { workPollInterval } from '@/lib/work-arrivals';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { FileDropzone, type UploadState } from '@/components/FileDropzone';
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
function RequestCard({ row }: { row: Artwork }) {
  const [comment, setComment] = useState('');
  const [fields, setFields] = useState<{ name: string; upload: UploadState }[]>([
    { name: '', upload: { kind: 'empty' } },
  ]);
  const refresh = useRefresh();
  const download = useMutation({
    mutationFn: async (f: Artwork['files'][number]) => {
      const grant = await api.artwork.download(row, f.id);
      const res = await fetch(grant.url, {
        headers: grant.headers,
        cache: 'no-store',
        credentials: 'omit',
      });
      if (!res.ok) throw new Error('Download refused');
      const url = URL.createObjectURL(await res.blob());
      const a = document.createElement('a');
      a.href = url;
      a.download = f.fileName;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    },
  });
  const [cover, setCover] = useState(false);
  const actions = cover ? row.coverActions : row.actions;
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
      <p className="whitespace-pre-wrap">{row.brief}</p>
      {row.files.length > 0 && (
        <ul>
          {row.files.map((f) => (
            <li key={f.id}>
              Set {f.version} · {f.documentName} · {f.fileName}{' '}
              <Button variant="outline" onClick={() => download.mutate(f)}>
                Download {f.documentName}
              </Button>
            </li>
          ))}
        </ul>
      )}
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
                pdfOnly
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
            Add another PDF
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
      {download.error && <p role="alert">Could not download the artwork.</p>}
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
    [brief, setBrief] = useState('');
  const refresh = useRefresh();
  const rows = useQuery({
    queryKey: ['artwork', orderId],
    queryFn: ({ signal }) => api.artwork.list(orderId, signal),
    retry: false,
  });
  const add = useMutation({
    mutationFn: () => api.artwork.create(orderId, name, brief, create!),
    onSuccess: async () => {
      setName('');
      setBrief('');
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
            New product name
            <Input value={name} onChange={(e) => setName(e.target.value)} />
          </label>
          <label>
            Artwork brief
            <Textarea value={brief} onChange={(e) => setBrief(e.target.value)} />
          </label>
          <Button
            disabled={!name.trim() || !brief.trim() || add.isPending}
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
          </summary>
          <CbmArtwork orderId={r.orderId} only={r.requestId} />
        </details>
      ))}
    </>
  );
}
