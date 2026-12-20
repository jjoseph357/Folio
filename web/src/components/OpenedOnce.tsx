import { useState, type ReactNode } from 'react';

/**
 * Builds a dialog the first time it opens and keeps it after that. A closed dialog that
 * is built anyway costs its whole content on every page that holds it: the reader carried
 * five of them, two thirds of its elements, built each time a score opened.
 */
export function OpenedOnce({ open, children }: { open: boolean; children: ReactNode }) {
  const [opened, setOpened] = useState(open);
  if (open && !opened) setOpened(true);
  return opened ? children : null;
}
