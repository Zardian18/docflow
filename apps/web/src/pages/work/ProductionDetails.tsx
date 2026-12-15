import { useQuery } from '@tanstack/react-query';
import { DocumentButtons } from '@/components/DocumentButtons';
import { api, errorMessage } from '@/lib/api';

export function ProductionDetails() {
  const records = useQuery({
    queryKey: ['work', 'production-details'],
    queryFn: ({ signal }) => api.productionDetails(signal),
  });
  if (records.error) return <p role="alert">Production details: {errorMessage(records.error)}</p>;
  if (!records.data?.length) return null;
  const groups = new Map<string, typeof records.data>();
  for (const row of records.data) {
    const group = groups.get(row.orderId) ?? [];
    group.push(row);
    groups.set(row.orderId, group);
  }
  return (
    <section
      aria-label="Production handovers"
      className="bg-card mb-4 space-y-2 rounded-xl border p-4"
    >
      <h2 className="font-semibold">Production handovers</h2>
      <p className="text-muted-foreground text-sm">
        Batch records shared by Production stay here after delivery.
      </p>
      {Array.from(groups, ([orderId, rows]) => (
        <details key={orderId} className="rounded-lg border p-3">
          <summary className="cursor-pointer text-sm font-medium">
            View production details · {rows[0]!.orderRef}
          </summary>
          <div className="mt-3 grid gap-3 md:grid-cols-2">
            {rows.map((b) => (
              <article
                key={b.documentId}
                aria-label={`Batch ${b.batchNo}`}
                className="bg-muted/40 min-w-0 space-y-2 rounded-lg p-3 text-sm wrap-anywhere"
              >
                <h3 className="font-semibold">
                  {b.productName} · {b.batchNo}
                </h3>
                <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1">
                  <dt>Manufacturer</dt>
                  <dd>{b.manufacturer}</dd>
                  <dt>Actual expiry</dt>
                  <dd>{b.expiry}</dd>
                  <dt>Packed weight</dt>
                  <dd>{b.packedKg} kg</dd>
                  <dt>Quantity</dt>
                  <dd>
                    {b.quantity} {b.unit}
                  </dd>
                </dl>
                <p className="whitespace-pre-wrap">{b.coaText}</p>
                <p>{b.fileName}</p>
                <DocumentButtons doc={{ id: b.documentId, kind: 'COA', fileMime: b.fileMime }} />
              </article>
            ))}
          </div>
        </details>
      ))}
    </section>
  );
}
