import type { WorkResponse } from '@docflow/shared';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from 'react-router';
import { toast } from 'sonner';
import { EmptyState } from '@/components/States';
import { api, ApiError, errorMessage } from '@/lib/api';
import { formatDateTime } from '@/lib/format';
import { waitedFor } from '@/lib/labels';

type Reminder = WorkResponse['reminders'][number];

export function ReminderList({ reminders, viewerId }: { reminders: Reminder[]; viewerId: string }) {
  const client = useQueryClient();
  const navigate = useNavigate();
  const scope = { queryKey: ['work', 'dashboard', viewerId] };
  const open = useMutation({
    mutationFn: (r: Reminder) => api.dismissReminder(r.id),
    onSuccess: async (_, r) => {
      await client.cancelQueries(scope);
      client.setQueriesData<WorkResponse>(
        scope,
        (old) => old && { ...old, reminders: old.reminders.filter((other) => other.id !== r.id) },
      );
      void navigate(`/orders/${r.orderId}#task-${r.taskId}`);
    },
    onError: (err) => {
      if (err instanceof ApiError && err.status === 404) {
        toast.info('This reminder is no longer available.');
        void client.invalidateQueries(scope);
      } else toast.error(errorMessage(err));
    },
  });
  if (!reminders.length)
    return (
      <EmptyState title="No overdue reminders">
        Assignments appear here after more than five full days without a handover.
      </EmptyState>
    );
  return (
    <section aria-label="Overdue assignments">
      <p className="text-muted-foreground mb-3 text-sm">
        Open a reminder to see its task in the chain. Only your reminder is cleared.
      </p>
      <ul className="flex flex-col gap-3">
        {reminders.map((r) => (
          <li key={r.id}>
            <button
              type="button"
              disabled={open.isPending}
              onClick={() => open.mutate(r)}
              className="bg-card hover:border-primary focus-visible:outline-primary flex w-full flex-col items-start gap-1 rounded-xl border p-4 text-left"
            >
              <strong className="text-primary break-all">{r.orderRef}</strong>
              <span className="break-words text-sm">
                {r.title}
                {r.productName && ` · ${r.productName}`}
              </span>
              <span className="text-muted-foreground text-sm">
                Pending {waitedFor(r.waitingSince)} · since {formatDateTime(r.waitingSince)}
              </span>
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}
