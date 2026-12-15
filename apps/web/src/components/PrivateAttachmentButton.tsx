import type { PrivateAttachment } from '@docflow/shared';
import { Paperclip } from 'lucide-react';
import { toast } from 'sonner';
import { api, errorMessage } from '@/lib/api';

/** Fetch a fresh, authorized link on every open, including from retained messages. */
export function PrivateAttachmentButton({ attachment }: { attachment: PrivateAttachment }) {
  const download = async () => {
    try {
      const { url } = await api.privateAttachments.fileLink(attachment.id);
      window.location.assign(url);
    } catch (err) {
      toast.error(errorMessage(err));
    }
  };
  return (
    <button
      type="button"
      className="text-primary inline-flex max-w-full items-center gap-1 self-start text-left text-[13px] hover:underline"
      onClick={() => void download()}
    >
      <Paperclip className="size-3.5 shrink-0" aria-hidden />
      <span className="break-all">Download {attachment.fileName}</span>
    </button>
  );
}
