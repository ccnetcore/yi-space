import { useRef, useState } from 'react';
import type { AcpOption } from '../shared/workbench';

type Kind = AcpOption['kind'];
type Selection = Partial<Record<Kind, string>>;

export function useAcpConfiguration(
  options: AcpOption[] | undefined,
  write: (configId: string, value: string) => Promise<AcpOption[] | undefined>,
  report: (message: string) => void,
) {
  const [pending, setPending] = useState<Selection>({});
  const queued = useRef<Selection>({});
  const active = useRef<Promise<boolean> | undefined>(undefined);

  async function drain() {
    let confirmed = options;
    try {
      while (queued.current.model || queued.current.effort) {
        const kind = queued.current.model ? 'model' : 'effort';
        const value = queued.current[kind]!;
        delete queued.current[kind];
        const configId = confirmed?.find(option => option.kind === kind)?.id
          ?? (kind === 'model' ? 'model' : 'reasoning_effort');
        try {
          confirmed = await write(configId, value) ?? confirmed;
        } catch (error) {
          if (!queued.current[kind]) throw error;
        }
      }
      return true;
    } catch (error) {
      queued.current = {};
      report(error instanceof Error ? error.message : String(error));
      return false;
    } finally {
      active.current = undefined;
      setPending({});
    }
  }

  function choose(kind: Kind, value: string) {
    setPending(previous => ({ ...previous, [kind]: value }));
    queued.current[kind] = value;
    active.current ??= drain();
  }

  return { pending, choose, flush: () => active.current ?? true };
}
