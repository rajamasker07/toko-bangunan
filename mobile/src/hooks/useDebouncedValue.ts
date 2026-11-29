import { useEffect, useState } from 'react';

/**
 * Menunda pembaruan nilai pencarian (default 350ms) agar Omni-Search AI Hybrid
 * tidak memicu request berlebih saat staf mengetik di layar HP.
 */
export function useDebouncedValue<T>(value: T, delayMs = 350): T {
  const [debounced, setDebounced] = useState<T>(value);

  useEffect(() => {
    const timer = setTimeout(() => {
      setDebounced(value);
    }, delayMs);

    return () => clearTimeout(timer);
  }, [value, delayMs]);

  return debounced;
}
