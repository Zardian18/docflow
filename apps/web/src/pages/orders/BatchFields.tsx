import type { Dispatch, SetStateAction } from 'react';
import { FileDropzone } from '@/components/FileDropzone';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';

import { emptyBatch, type BatchDraft } from './batchDraft';
const fields = {
  batchNo: 'Batch number',
  manufacturer: 'Manufacturer',
  expiry: 'Actual expiry',
  packedKg: 'Packed weight (kg)',
  quantity: 'Quantity',
  unit: 'Unit',
} as const;

export function BatchFields({
  products,
  rows,
  setRows,
}: {
  products: { id: string; name: string }[];
  rows: BatchDraft[];
  setRows: Dispatch<SetStateAction<BatchDraft[]>>;
}) {
  const update = (key: string, change: Partial<BatchDraft>) =>
    setRows((current) => current.map((row) => (row.key === key ? { ...row, ...change } : row)));
  return products.map((product) => {
    const list = rows.filter((row) => row.productId === product.id);
    return (
      <section key={product.id} className="space-y-3">
        <h4 className="font-semibold">{product.name}</h4>
        {list.map((row, i) => (
          <fieldset key={row.key} className="min-w-0 space-y-3 rounded-lg border p-3">
            <legend className="px-1 text-sm font-medium">Batch {i + 1}</legend>
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
              {(Object.keys(fields) as (keyof typeof fields)[]).map((k) => (
                <label key={k} className="grid min-w-0 gap-1 text-sm">
                  {fields[k]}
                  <Input
                    type={k === 'expiry' ? 'date' : 'text'}
                    inputMode={k === 'quantity' || k === 'packedKg' ? 'decimal' : undefined}
                    value={row[k]}
                    onChange={(e) => update(row.key, { [k]: e.target.value })}
                  />
                </label>
              ))}
            </div>
            <label className="grid gap-1 text-sm">
              COA text
              <Textarea
                value={row.coaText}
                onChange={(e) => update(row.key, { coaText: e.target.value })}
              />
            </label>
            <FileDropzone
              compact
              label="Attach the certificate of analysis"
              state={row.upload}
              onChange={(upload) =>
                update(row.key, { upload, uploadId: upload.kind === 'done' ? upload.uploadId : '' })
              }
            />
            {list.length > 1 && (
              <Button
                type="button"
                size="sm"
                variant="ghost"
                onClick={() => setRows((current) => current.filter((b) => b.key !== row.key))}
              >
                Remove batch
              </Button>
            )}
          </fieldset>
        ))}
        <Button
          type="button"
          variant="outline"
          onClick={() => setRows((current) => [...current, emptyBatch(product.id)])}
        >
          Add batch
        </Button>
      </section>
    );
  });
}
