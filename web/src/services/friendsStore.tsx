import { type ReactNode, useSyncExternalStore } from 'react';
import type { FriendView } from './socialClient';

// Friends change often (a friend turning pages changes their "Playing" line every check).
// Kept outside App's state, so only what shows friends redraws: never the open score or
// the library.

let friends: FriendView[] = [];
let friendsJson = '[]';
const listeners = new Set<() => void>();

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Replaces the list; does nothing when it hasn't changed. */
export function setFriendsList(next: FriendView[]): void {
  const json = JSON.stringify(next);
  if (json === friendsJson) return;
  friendsJson = json;
  friends = next;
  for (const listener of listeners) listener();
}

const getFriends = () => friends;
const getOnlineCount = () => friends.reduce((n, f) => n + (f.online ? 1 : 0), 0);

/** How many friends are online now (outside React). */
export const onlineFriendsCount = getOnlineCount;

export function useFriends(): FriendView[] {
  return useSyncExternalStore(subscribe, getFriends);
}

/** Redraws its user only when the number of friends online changes. */
export function useOnlineFriendsCount(): number {
  return useSyncExternalStore(subscribe, getOnlineCount);
}

/** Renders its children with the current friends; only this part redraws when they change. */
export function WithFriends({ children }: { children: (friends: FriendView[]) => ReactNode }) {
  return <>{children(useFriends())}</>;
}
