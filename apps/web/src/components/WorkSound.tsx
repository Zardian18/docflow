import type { WorkResponse } from '@docflow/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Volume2, VolumeX } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { useLocation } from 'react-router';
import { api } from '@/lib/api';
import { arrivalTracker, workPollInterval } from '@/lib/work-arrivals';
import { Button } from './ui/button';

const retention = 7 * 24 * 60 * 60 * 1000;
function preference(key: string) {
  try {
    return localStorage.getItem(key) ?? '';
  } catch {
    return '';
  }
}

export function WorkSound({ account }: { account: string }) {
  const key = `docflow:sound:${account}`;
  const client = useQueryClient();
  const { pathname } = useLocation();
  const [setting, setSetting] = useState(() => preference(key));
  const enabled = setting.startsWith('on:');
  const [hint, setHint] = useState('');
  const audio = useRef<AudioContext | null>(null);
  const buffer = useRef<AudioBuffer | null>(null);
  const loading = useRef<Promise<void> | null>(null);
  // Only opted-in users away from My Work need a dashboard observer. On My Work,
  // the existing (possibly filtered) request already carries the same arrival identities.
  useQuery({
    queryKey: ['work', 'dashboard', account, { sort: 'waiting', dir: 'asc' }],
    queryFn: ({ signal }) => api.work({}, signal),
    enabled: enabled && pathname !== '/work',
    refetchInterval: workPollInterval,
    refetchOnWindowFocus: true,
  });

  useEffect(() => {
    const sync = (e: StorageEvent) => {
      if (!e.key || e.key === key) setSetting(preference(key));
    };
    window.addEventListener('storage', sync);
    return () => {
      window.removeEventListener('storage', sync);
      void audio.current?.close().catch(() => {});
      audio.current = null;
    };
  }, [key]);

  async function unlock() {
    try {
      const ctx = (audio.current ??= new AudioContext());
      if (ctx.state !== 'running') await ctx.resume();
      if (!loading.current)
        loading.current = fetch('/notification.wav')
          .then(async (r) => {
            if (!r.ok) throw new Error();
            buffer.current = await ctx.decodeAudioData(await r.arrayBuffer());
          })
          .catch((e) => {
            loading.current = null;
            throw e;
          });
      await loading.current;
      setHint('');
    } catch {
      setHint('Audio unavailable. Check browser sound settings.');
    }
  }
  useEffect(() => {
    if (!enabled) return;
    let active = true;
    let receive = arrivalTracker(account);
    let last = 0;
    const gesture = () => {
      if (audio.current?.state !== 'running' || !buffer.current) void unlock();
    };
    window.addEventListener('click', gesture);
    window.addEventListener('keydown', gesture);
    const stop = client.getQueryCache().subscribe((event) => {
      if (
        event.type !== 'updated' ||
        event.action.type !== 'success' ||
        event.action.manual ||
        event.query.queryKey[0] !== 'work' ||
        event.query.queryKey[1] !== 'dashboard' ||
        event.query.queryKey[2] !== account
      )
        return;
      const work = event.action.data as WorkResponse;
      const now = Date.now();
      if (now - last >= retention) receive = arrivalTracker(account);
      last = now;
      const fresh = receive(work);
      const ctx = audio.current;
      const sample = buffer.current;
      if (!fresh.length || !ctx || ctx.state !== 'running' || !sample || !navigator.locks) return;
      void navigator.locks
        .request(key, () => {
          if (!active || preference(key) !== setting || ctx.state !== 'running') return;
          const claimsKey = `${key}:claims`;
          const claims: Record<string, number> = JSON.parse(
            localStorage.getItem(claimsKey) ?? '{}',
          );
          if (fresh.every((id) => id in claims)) return;
          for (const id of Object.keys(claims))
            if (now - claims[id]! >= retention) delete claims[id];
          for (const id of fresh) claims[id] = now;
          localStorage.setItem(claimsKey, JSON.stringify(claims));
          const source = ctx.createBufferSource();
          source.buffer = sample;
          source.connect(ctx.destination);
          source.onended = () => source.disconnect();
          source.start();
        })
        .catch(() => setHint('Sound unavailable in this browser.'));
    });
    void client.invalidateQueries({ queryKey: ['work', 'dashboard', account] });
    return () => {
      active = false;
      stop();
      window.removeEventListener('click', gesture);
      window.removeEventListener('keydown', gesture);
    };
  }, [account, client, enabled, key, setting]);
  const Icon = enabled ? Volume2 : VolumeX;
  return (
    <div className="flex flex-wrap items-center justify-end gap-2 px-4 pt-2">
      <span role="status" className="text-muted-foreground text-xs">
        {hint}
      </span>
      <Button
        type="button"
        variant="ghost"
        size="sm"
        aria-label="Notification sound"
        aria-pressed={enabled}
        title="New assignments and private messages while DocFlow is open"
        onClick={() => {
          try {
            if (!enabled && !navigator.locks) {
              setHint('Sound unavailable in this browser.');
              return;
            }
            const next = enabled ? 'off' : `on:${crypto.randomUUID()}`;
            localStorage.setItem(key, next);
            setSetting(next);
            setHint('');
            if (!enabled) void unlock();
          } catch {
            setHint('Allow browser storage to save this setting.');
          }
        }}
      >
        <Icon aria-hidden />
        Sound {enabled ? 'on' : 'off'}
      </Button>
    </div>
  );
}
