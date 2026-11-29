import { decodeCursor, encodeCursor, processPaginatedRecords } from './cursor-pagination.helper';

describe('CursorPaginationHelper', () => {
  describe('decodeCursor', () => {
    it('should return undefined when cursor is not provided', () => {
      expect(decodeCursor(undefined)).toBeUndefined();
      expect(decodeCursor('')).toBeUndefined();
    });

    it('should decode a valid base64 json cursor', () => {
      const encoded = Buffer.from(JSON.stringify({ id: 'item-123' })).toString('base64');
      expect(decodeCursor(encoded)).toEqual({ id: 'item-123' });
    });

    it('should decode a cursor with createdAt', () => {
      const encoded = encodeCursor({ id: 'item-123', createdAt: '2026-01-01T00:00:00.000Z' });
      expect(decodeCursor(encoded)).toEqual({
        id: 'item-123',
        createdAt: '2026-01-01T00:00:00.000Z',
      });
    });

    it('should return undefined for invalid cursor payload', () => {
      const invalid = Buffer.from('not-json').toString('base64');
      expect(decodeCursor(invalid)).toBeUndefined();
    });

    it.each([
      ['null', 'null'],
      ['a number', '5'],
      ['a string', '"abc"'],
      ['an object without id', '{"createdAt":"2026-01-01T00:00:00.000Z"}'],
      ['a non-string id', '{"id":42}'],
      ['an empty id', '{"id":""}'],
      ['a non-string createdAt', '{"id":"x","createdAt":123}'],
    ])('should return undefined for valid JSON that is %s', (_label, json) => {
      expect(decodeCursor(Buffer.from(json).toString('base64'))).toBeUndefined();
    });
  });

  describe('processPaginatedRecords', () => {
    it('should return data and null nextCursor when records length <= limit', () => {
      const records = [{ id: '1' }, { id: '2' }];
      const result = processPaginatedRecords(records, 5, (r) => r.id);

      expect(result.data).toEqual(['1', '2']);
      expect(result.nextCursor).toBeNull();
    });

    it('should return sliced data and nextCursor when records length > limit', () => {
      const records = [{ id: '1' }, { id: '2' }, { id: '3' }];
      const result = processPaginatedRecords(records, 2, (r) => r.id);

      expect(result.data).toEqual(['1', '2']);
      expect(result.nextCursor).not.toBeNull();

      const decoded = decodeCursor(result.nextCursor as string);
      expect(decoded).toEqual({ id: '2' });
    });

    it('should build the cursor from cursorOf when provided', () => {
      const t = (n: number) => new Date(Date.UTC(2026, 0, n));
      const records = [
        { id: 'a', createdAt: t(3) },
        { id: 'b', createdAt: t(2) },
        { id: 'c', createdAt: t(1) },
      ];
      const result = processPaginatedRecords(
        records,
        2,
        (r) => r.id,
        (r) => ({ id: r.id, createdAt: r.createdAt.toISOString() }),
      );

      expect(decodeCursor(result.nextCursor as string)).toEqual({
        id: 'b',
        createdAt: t(2).toISOString(),
      });
    });
  });
});
