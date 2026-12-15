import { useMutation } from '@tanstack/react-query';
import { useState } from 'react';
import { toast } from 'sonner';
import { FileDropzone, type UploadState } from '@/components/FileDropzone';
import { PrivatePicker, type PrivateValue } from '@/components/PrivatePicker';
import { FormError } from '@/components/forms';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { api, errorMessage } from '@/lib/api';
import { useRefreshOrder } from '@/lib/refresh';

export function MarketingUpdateCard({ orderId }: { orderId: string }) {
  const [comment, setComment] = useState('');
  const [file, setFile] = useState<UploadState>({ kind: 'empty' });
  const [audience, setAudience] = useState<PrivateValue | null>(null);
  const refresh = useRefreshOrder(orderId, ['order', 'timeline', 'work']);
  const post = useMutation({
    mutationFn: () =>
      api.orders.postMarketingUpdate(orderId, {
        comment: comment.trim(),
        attachmentUploadId: file.kind === 'done' ? file.uploadId : undefined,
        privateTo: audience
          ? { teams: audience.teams, employeeIds: audience.people.map((p) => p.id) }
          : undefined,
      }),
    onSuccess: async () => {
      setComment('');
      setFile({ kind: 'empty' });
      setAudience(null);
      await refresh();
      toast.success('Update posted');
    },
  });
  return (
    <section
      aria-labelledby="marketing-update-title"
      className="bg-card space-y-3 rounded-xl border p-4 sm:p-5"
    >
      <h2 id="marketing-update-title" className="text-base font-semibold">
        Add update
      </h2>
      <p className="text-muted-foreground text-sm">
        Share a Phase 2 update without changing who holds the work.
      </p>
      <fieldset disabled={post.isPending} className="min-w-0 space-y-3">
        <div className="grid gap-1.5">
          <Label htmlFor="marketing-comment">Comment (required)</Label>
          <Textarea
            id="marketing-comment"
            required
            maxLength={4000}
            value={comment}
            onChange={(e) => setComment(e.target.value)}
          />
        </div>
        <FileDropzone
          pdfOnly
          compact
          label="Attach a PDF (optional)"
          state={file}
          onChange={setFile}
        />
        {file.kind === 'error' && (
          <Button variant="ghost" onClick={() => setFile({ kind: 'empty' })}>
            Remove attachment
          </Button>
        )}
        <PrivatePicker orderUpdate orderId={orderId} value={audience} onChange={setAudience} />
        {!audience && (
          <p className="text-muted-foreground text-xs">
            Everyone who can see this order can read this update and open its PDF.
          </p>
        )}
        <FormError message={post.error ? errorMessage(post.error) : undefined} />
        <Button
          disabled={
            post.isPending || !comment.trim() || file.kind === 'uploading' || file.kind === 'error'
          }
          onClick={() => post.mutate()}
        >
          {post.isPending ? 'Posting…' : 'Post update'}
        </Button>
      </fieldset>
    </section>
  );
}
