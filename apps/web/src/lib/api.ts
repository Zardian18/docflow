import {
  ApiErrorBody,
  Buyer,
  BuyerOption,
  ComponentChange,
  ComponentTables,
  Employee,
  Me,
  OrderDetail,
  OrderEvent,
  OrderSummary,
  paginated,
  PasswordLink,
  PersonOption,
  ShareCandidate,
  PingResponse,
  PresignResponse,
  SlotAssignment,
  WorkResponse,
  ProductionDetail,
  type BuyerUpsert,
  type Capability,
  type ChangePasswordRequest,
  type ComponentInput,
  type EmployeeCreate,
  type EmployeeListQuery,
  type EmployeeUpdate,
  type ListQuery,
  type LoginRequest,
  type MarketingUpdate,
  type OrderCreate,
  type OrderListQuery,
  type OrderSlotUpdate,
  type PresignRequest,
  type SetPasswordRequest,
  type Slot,
  type TaskActionRequest,
  type WorkQuery,
} from '@docflow/shared';
import { z } from 'zod';

const baseUrl = import.meta.env.VITE_API_BASE_URL?.replace(/\/+$/, '') ?? '';

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly details?: unknown,
  ) {
    super(message);
  }
}

/** Called on any 401 from an authenticated request (session expired or revoked). */
let onUnauthorized: (() => void) | undefined;
export const setUnauthorizedHandler = (handler: () => void) => {
  onUnauthorized = handler;
};

/**
 * Called on any 403 from a FORBIDDEN refusal. The usual cause is signing in as someone else
 * in another tab: every tab shares one session cookie, so this tab's page no longer matches
 * who the server sees. The handler re-checks who is signed in.
 */
let onForbidden: (() => void) | undefined;
export const setForbiddenHandler = (handler: () => void) => {
  onForbidden = handler;
};

interface RequestOptions {
  method?: 'GET' | 'POST' | 'PUT' | 'DELETE';
  body?: unknown;
  signal?: AbortSignal;
  /** Don't trigger the global sign-out on 401 (login form, "who am I" probe). */
  quiet401?: boolean;
}

async function request(path: string, options: RequestOptions = {}): Promise<unknown> {
  const { method = 'GET', body, signal, quiet401 } = options;
  let res: Response;
  try {
    res = await fetch(`${baseUrl}${path}`, {
      method,
      credentials: 'include',
      signal,
      headers: body !== undefined ? { 'content-type': 'application/json' } : undefined,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
  } catch (err) {
    if ((err as Error).name === 'AbortError') throw err;
    throw new ApiError(
      0,
      'NETWORK',
      'Could not reach the server. Check your connection and try again.',
    );
  }

  if (res.status === 204 || res.status === 202) return undefined;
  const data: unknown = await res.json().catch(() => undefined);
  if (res.ok) return data;

  const parsed = ApiErrorBody.safeParse(data);
  const error = parsed.success
    ? new ApiError(res.status, parsed.data.error, parsed.data.message, parsed.data.details)
    : res.status === 429
      ? // Not our API's own limit (that one answers in JSON): a host in front of it (D47)
        new ApiError(
          429,
          'BUSY',
          'The server is busy right now. Please wait a minute and try again.',
        )
      : new ApiError(res.status, 'HTTP_ERROR', `The server returned an error (${res.status}).`);
  if (res.status === 401 && !quiet401) onUnauthorized?.();
  if (res.status === 403 && error.code === 'FORBIDDEN') onForbidden?.();
  throw error;
}

const get = <T extends z.ZodType>(schema: T, path: string, signal?: AbortSignal) =>
  request(path, { signal }).then((d) => schema.parse(d) as z.output<T>);

/** Query string from a filter object; empty and undefined values are left out. */
function listParams(query: object) {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query as Record<string, unknown>)) {
    if (value !== undefined && value !== '') params.set(key, String(value));
  }
  return params.toString();
}

/** One path segment; ids come from the URL bar, so a crafted link can't reach another endpoint */
const seg = encodeURIComponent;

const artworkSchema = z.object({
  id: z.uuid(),
  orderId: z.uuid(),
  productName: z.string(),
  brief: z.string(),
  state: z.string(),
  revision: z.number(),
  version: z.number(),
  actions: z.string().array(),
  coverActions: z.string().array(),
  coverToken: z.string().nullable(),
  files: z.array(
    z.object({
      id: z.uuid(),
      /** 0: attached by the Creator with the request (D49); 1 and up: Design's sets */
      version: z.number(),
      documentName: z.string(),
      fileName: z.string(),
      fileMime: z.string().default('application/pdf'),
    }),
  ),
  history: z.array(
    z.object({
      actor: z.string(),
      at: z.string(),
      comment: z.string().nullable(),
      details: z.object({ action: z.string() }),
    }),
  ),
});
export type Artwork = z.infer<typeof artworkSchema>;
export const api = {
  artwork: {
    fileLink: (orderId: string, requestId: string, fileId: string, mode: 'view' | 'download') =>
      get(
        z.object({ url: z.url({ protocol: /^https?$/ }) }),
        `/v1/orders/${seg(orderId)}/artwork/${seg(requestId)}/files/${seg(fileId)}?mode=${mode}`,
      ),
    list: (id: string, signal?: AbortSignal) =>
      get(artworkSchema.array(), `/v1/orders/${seg(id)}/artwork`, signal),
    queue: (cover: boolean, signal?: AbortSignal) =>
      get(
        z.array(
          z.object({
            orderId: z.uuid(),
            requestId: z.uuid(),
            ref: z.string(),
            productName: z.string(),
            documents: z.number().default(0),
            since: z.string().nullable().default(null),
          }),
        ),
        cover ? '/v1/artwork-work?cover=yes' : '/v1/artwork-work',
        signal,
      ),
    create: (
      id: string,
      productName: string,
      brief: string,
      preparation: string,
      uploadIds: string[],
    ) =>
      request(`/v1/orders/${seg(id)}/artwork`, {
        method: 'POST',
        body: { productName, brief, preparation, uploadIds },
      }),
    act: (
      r: Artwork,
      action: string,
      comment: string,
      files: { documentName: string; uploadId: string }[],
    ) =>
      request(`/v1/orders/${seg(r.orderId)}/artwork/${seg(r.id)}/actions`, {
        method: 'POST',
        body: {
          action,
          revision: r.revision,
          coverToken: r.coverActions.includes(action) ? r.coverToken : undefined,
          comment,
          files,
        },
      }),
  },
  ping: (signal?: AbortSignal) => get(PingResponse, '/v1/ping', signal),

  auth: {
    me: (signal?: AbortSignal) =>
      request('/v1/auth/me', { signal, quiet401: true }).then((d) => Me.parse(d)),
    login: (body: LoginRequest) =>
      request('/v1/auth/login', { method: 'POST', body, quiet401: true }).then((d) => Me.parse(d)),
    logout: () => request('/v1/auth/logout', { method: 'POST', body: {} }),
    changePassword: (body: ChangePasswordRequest) =>
      request('/v1/auth/change-password', { method: 'POST', body }),
    setPassword: (body: SetPasswordRequest) =>
      request('/v1/auth/set-password', { method: 'POST', body }),
    forgotPassword: (email: string) =>
      request('/v1/auth/forgot-password', { method: 'POST', body: { email } }),
  },

  employees: {
    list: (query: Partial<EmployeeListQuery>, signal?: AbortSignal) =>
      get(paginated(Employee), `/v1/employees?${listParams(query)}`, signal),
    create: (body: EmployeeCreate) =>
      request('/v1/employees', { method: 'POST', body }).then((d) => Employee.parse(d)),
    remove: (id: string) => request(`/v1/employees/${seg(id)}`, { method: 'DELETE' }),
    update: (id: string, body: EmployeeUpdate) =>
      request(`/v1/employees/${seg(id)}`, { method: 'PUT', body }).then((d) => Employee.parse(d)),
    passwordLink: (id: string) =>
      request(`/v1/employees/${seg(id)}/password-link`, { method: 'POST', body: {} }).then((d) =>
        PasswordLink.parse(d),
      ),
  },

  buyers: {
    list: (query: Partial<ListQuery>, signal?: AbortSignal) =>
      get(paginated(Buyer), `/v1/buyers?${listParams(query)}`, signal),
    get: (id: string, signal?: AbortSignal) => get(Buyer, `/v1/buyers/${seg(id)}`, signal),
    create: (body: BuyerUpsert) =>
      request('/v1/buyers', { method: 'POST', body }).then((d) => Buyer.parse(d)),
    update: (id: string, body: BuyerUpsert) =>
      request(`/v1/buyers/${seg(id)}`, { method: 'PUT', body }).then((d) => Buyer.parse(d)),
    remove: (id: string) => request(`/v1/buyers/${seg(id)}`, { method: 'DELETE' }),
  },

  lookups: {
    people: (capability: Capability, q: string, signal?: AbortSignal) =>
      get(PersonOption.array(), `/v1/lookups/people?${listParams({ capability, q })}`, signal),
    buyerSlots: (id: string, signal?: AbortSignal) =>
      get(SlotAssignment.array(), `/v1/lookups/buyers/${seg(id)}/slots`, signal),
    /** `forOrder`: only the buyers this person can start an order for (D52) */
    buyers: (q: string, signal?: AbortSignal, forOrder = false) =>
      get(
        BuyerOption.array(),
        `/v1/lookups/buyers?${listParams({ q, ...(forOrder ? { forOrder: 'yes' } : {}) })}`,
        signal,
      ),
  },

  orders: {
    create: (body: OrderCreate) =>
      request('/v1/orders', { method: 'POST', body }).then((d) =>
        z.object({ id: z.uuid() }).parse(d),
      ),
    list: (query: OrderListQuery, signal?: AbortSignal) =>
      get(paginated(OrderSummary), `/v1/orders?${listParams(query)}`, signal),
    get: (id: string, signal?: AbortSignal) => get(OrderDetail, `/v1/orders/${seg(id)}`, signal),
    postMarketingUpdate: (id: string, body: MarketingUpdate) =>
      request(`/v1/orders/${seg(id)}/marketing-updates`, { method: 'POST', body }),
    timeline: (id: string, signal?: AbortSignal) =>
      get(OrderEvent.array(), `/v1/orders/${seg(id)}/timeline`, signal),
    cancel: (id: string, reason: string) =>
      request(`/v1/orders/${seg(id)}/cancel`, { method: 'POST', body: { reason } }),
    replacePerson: (
      id: string,
      body: { slot: Slot; fromEmployeeId: string; toEmployeeId: string; reason: string },
    ) => request(`/v1/orders/${seg(id)}/replace-person`, { method: 'POST', body }),
    /** Who a private message on this order can be shared with (D31) */
    shareCandidates: (id: string, q: string, signal?: AbortSignal) =>
      get(
        ShareCandidate.array(),
        `/v1/orders/${seg(id)}/share-candidates?${listParams({ q })}`,
        signal,
      ),
    rename: (id: string, ref: string) =>
      request(`/v1/orders/${seg(id)}/ref`, { method: 'PUT', body: { ref } }),
    updateSlot: (id: string, slot: Slot, body: OrderSlotUpdate) =>
      request(`/v1/orders/${seg(id)}/slots/${seg(slot)}`, { method: 'PUT', body }),
    components: (id: string, signal?: AbortSignal) =>
      get(ComponentTables, `/v1/orders/${seg(id)}/components`, signal),
  },

  tasks: {
    act: (taskId: string, body: TaskActionRequest) =>
      request(`/v1/tasks/${seg(taskId)}/actions`, { method: 'POST', body }),
  },

  components: {
    add: (orderId: string, productId: string, body: ComponentInput) =>
      request(`/v1/orders/${seg(orderId)}/products/${seg(productId)}/components`, {
        method: 'POST',
        body,
      }),
    update: (id: string, body: ComponentInput) =>
      request(`/v1/components/${seg(id)}`, { method: 'PUT', body }),
    updateRevision: (id: string, round: string, body: ComponentInput) =>
      request(`/v1/components/${seg(id)}/revisions/${seg(round)}`, { method: 'PUT', body }),
    remove: (id: string, comment?: string) =>
      request(`/v1/components/${seg(id)}?${listParams({ comment })}`, { method: 'DELETE' }),
    history: (id: string, signal?: AbortSignal) =>
      get(ComponentChange.array(), `/v1/components/${seg(id)}/history`, signal),
    /** Attach the component's purchase order (D29) */
    uploadPo: (id: string, uploadId: string) =>
      request(`/v1/components/${seg(id)}/po`, { method: 'POST', body: { uploadId } }),
  },

  documents: {
    /** view: open a PDF or image in the browser; download: save it. */
    fileLink: (id: string, mode: 'view' | 'download' = 'download') =>
      get(
        z.object({ url: z.url({ protocol: /^https?$/ }), expiresAt: z.string() }),
        `/v1/documents/${seg(id)}/file?mode=${mode}`,
      ),
  },

  productionDetails: (signal?: AbortSignal) =>
    get(z.array(ProductionDetail), '/v1/production-details', signal),
  dismissReminder: (id: string) =>
    request(`/v1/work/reminders/${seg(id)}/dismiss`, { method: 'POST', body: {} }),
  work: (query: WorkQuery, signal?: AbortSignal) =>
    get(WorkResponse, `/v1/work?${listParams(query)}`, signal),

  privateAttachments: {
    fileLink: (id: string) =>
      get(
        z.object({ url: z.url({ protocol: /^https?$/ }), expiresAt: z.string() }),
        `/v1/private-attachments/${seg(id)}/file`,
      ),
  },

  notices: {
    read: (id: string) => request(`/v1/notices/${seg(id)}/read`, { method: 'POST' }),
  },

  uploads: {
    presign: (body: PresignRequest) =>
      request('/v1/uploads/presign', { method: 'POST', body }).then((d) =>
        PresignResponse.parse(d),
      ),
  },
};

/**
 * PUTs a file straight to storage with the presigned URL (bytes never pass through the
 * API). XHR rather than fetch, because only XHR reports upload progress.
 */
export function uploadToStorage(
  file: File,
  target: PresignResponse,
  onProgress: (fraction: number) => void,
  signal?: AbortSignal,
): Promise<void> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('PUT', target.url);
    for (const [name, value] of Object.entries(target.headers)) xhr.setRequestHeader(name, value);
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable) onProgress(e.loaded / e.total);
    };
    xhr.onload = () =>
      xhr.status >= 200 && xhr.status < 300
        ? resolve()
        : reject(new ApiError(xhr.status, 'UPLOAD_FAILED', 'The upload was refused. Try again.'));
    xhr.onerror = () =>
      reject(
        new ApiError(0, 'UPLOAD_FAILED', 'The upload failed. Check your connection and try again.'),
      );
    xhr.onabort = () => reject(new DOMException('Upload cancelled', 'AbortError'));
    signal?.addEventListener('abort', () => xhr.abort());
    xhr.send(file);
  });
}

/** A message safe to show the user for any thrown value. */
export function errorMessage(err: unknown): string {
  if (err instanceof ApiError) {
    if (err.code === 'VALIDATION') return 'Some fields are invalid. Check the form and try again.';
    return err.message;
  }
  return 'Something went wrong. Try again.';
}
