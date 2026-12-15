import type { ProductionBatch } from '@docflow/shared';
import type { UploadState } from '@/components/FileDropzone';

export type BatchDraft = ProductionBatch & { key: string; upload: UploadState };
export const emptyBatch = (productId: string): BatchDraft => ({
  key: crypto.randomUUID(),
  productId,
  batchNo: '',
  manufacturer: '',
  expiry: '',
  packedKg: '',
  quantity: '',
  unit: '',
  coaText: '',
  uploadId: '',
  upload: { kind: 'empty' },
});
