// Shared helpers for core integration tests. Test-only (excluded from the public index).
import { userEvents, type Database } from '@colophon/db';
import { asc, eq } from 'drizzle-orm';

/** All events for a user, oldest first. */
export async function eventsFor(db: Database, userId: string) {
  return db
    .select()
    .from(userEvents)
    .where(eq(userEvents.userId, userId))
    .orderBy(asc(userEvents.occurredAt), asc(userEvents.id));
}

/** Event types for a user, oldest first. */
export async function eventTypes(db: Database, userId: string): Promise<string[]> {
  return (await eventsFor(db, userId)).map((e) => e.type);
}
