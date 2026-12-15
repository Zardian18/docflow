import { TEAM_LABEL, TEAMS, type ShareCandidate, type Team } from '@docflow/shared';
import { Lock, X } from 'lucide-react';
import { useId } from 'react';
import { AsyncCombobox } from '@/components/AsyncCombobox';
import { Button } from '@/components/ui/button';
import { api } from '@/lib/api';

export interface PrivateValue {
  people: ShareCandidate[];
  teams: Team[];
}

/**
 * "Make this private" (D29): when on, only the people and teams picked here see this action and
 * its comment, plus whoever the step goes to, the writer and Admin. The order's approvers and
 * Head Approvers, in any slot, are always tagged (D32). Tagged people get a notice on My Work.
 */
export function PrivatePicker({
  orderId,
  value,
  onChange,
  orderUpdate = false,
}: {
  orderId: string;
  value: PrivateValue | null;
  orderUpdate?: boolean;
  onChange: (v: PrivateValue | null) => void;
}) {
  const id = useId();
  return (
    <div className="flex flex-col gap-2 rounded-lg border p-3">
      <label className="flex items-center gap-2 text-[13px] font-medium">
        <input
          type="checkbox"
          className="accent-primary size-4"
          checked={value !== null}
          onChange={(e) => onChange(e.target.checked ? { people: [], teams: [] } : null)}
        />
        <Lock className="size-3.5" aria-hidden />
        Make this private
      </label>
      {value && (
        <>
          <p className="text-muted-foreground text-xs">
            {orderUpdate
              ? 'You, the people and teams you tag, Admin and approvers can read this update.'
              : 'Only the people and teams you add here will see this, plus whoever the step goes to and Admin.'}{' '}
            The order’s approvers and Head Approvers are always tagged. Everyone tagged gets a
            notice on My Work.
          </p>
          <AsyncCombobox
            label="Share with a person"
            anyLabel="Add a person"
            placeholder="Search by name"
            queryKey={`share-candidates-${orderId}`}
            value={null}
            search={async (q, signal) =>
              // Anyone in a team, and this order's Marketing and Creator (D31)
              (await api.orders.shareCandidates(orderId, q, signal)).map((p) => ({
                id: p.id,
                label: p.name,
              }))
            }
            onChange={(o) => {
              if (!o || value.people.some((p) => p.id === o.id)) return;
              onChange({
                ...value,
                people: [...value.people, { id: o.id, name: o.label }],
              });
            }}
          />
          {value.people.length > 0 && (
            <ul className="flex flex-wrap gap-1.5" aria-label="Shared with">
              {value.people.map((p) => (
                <li
                  key={p.id}
                  className="bg-primary-soft text-primary inline-flex items-center gap-1 rounded-full py-0.5 pr-1 pl-2.5 text-[13px]"
                >
                  {p.name}
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    className="size-5 rounded-full"
                    aria-label={`Remove ${p.name}`}
                    onClick={() =>
                      onChange({ ...value, people: value.people.filter((x) => x.id !== p.id) })
                    }
                  >
                    <X className="size-3" aria-hidden />
                  </Button>
                </li>
              ))}
            </ul>
          )}
          <fieldset className="flex flex-wrap gap-x-4 gap-y-1.5">
            <legend className="text-muted-foreground mb-1 text-xs">Share with a whole team</legend>
            {TEAMS.map((t) => (
              <label
                key={t}
                htmlFor={`${id}-${t}`}
                className="flex items-center gap-1.5 text-[13px]"
              >
                <input
                  id={`${id}-${t}`}
                  type="checkbox"
                  className="accent-primary size-4"
                  checked={value.teams.includes(t)}
                  onChange={(e) =>
                    onChange({
                      ...value,
                      teams: e.target.checked
                        ? [...value.teams, t]
                        : value.teams.filter((x) => x !== t),
                    })
                  }
                />
                {TEAM_LABEL[t]}
              </label>
            ))}
          </fieldset>
        </>
      )}
    </div>
  );
}
