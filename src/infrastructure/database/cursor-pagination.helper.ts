export interface DecodedCursor {
  id: string;
  /** ISO timestamp of the last item. Absent in legacy id-only cursors. */
  createdAt?: string;
}

export function encodeCursor(payload: DecodedCursor): string {
  return Buffer.from(JSON.stringify(payload)).toString('base64');
}

export function decodeCursor(cursor?: string): DecodedCursor | undefined {
  if (!cursor) return undefined;
  try {
    const jsonStr = Buffer.from(cursor, 'base64').toString('utf8');
    const parsed: unknown = JSON.parse(jsonStr);
    if (typeof parsed !== 'object' || parsed === null) return undefined;

    const { id, createdAt } = parsed as { id?: unknown; createdAt?: unknown };
    if (typeof id !== 'string' || id.length === 0) return undefined;
    if (createdAt === undefined) return { id };
    if (typeof createdAt !== 'string') return undefined;

    return { id, createdAt };
  } catch {
    return undefined;
  }
}

export function processPaginatedRecords<TRecord extends { id: string }, TDomain>(
  records: TRecord[],
  limit: number,
  toDomain: (record: TRecord) => TDomain,
  /** What identifies a position in the ordering. Defaults to id-only. */
  cursorOf: (record: TRecord) => DecodedCursor = (r) => ({ id: r.id }),
): { data: TDomain[]; nextCursor: string | null } {
  const hasMore = records.length > limit;
  const data = records.slice(0, limit);
  const lastItem = data[data.length - 1];
  const nextCursor = hasMore && lastItem ? encodeCursor(cursorOf(lastItem)) : null;

  return {
    data: data.map((r) => toDomain(r)),
    nextCursor,
  };
}
