import { HOSTNAME_LABEL_PATTERN } from '@exposemcp/shared';
import { z } from 'zod';
import { DEFAULT_OWNER_API_PAGE_ROWS, MAX_OWNER_API_PAGE_ROWS } from './http-constants.ts';

export interface Page<Item> {
  items: Item[];
  nextCursor: string | null;
}

type PageSchema<Item extends z.ZodType> = z.ZodObject<{
  items: z.ZodArray<Item>;
  nextCursor: z.ZodNullable<z.ZodString>;
}>;

/** An address without a path. Plain HTTP is only accepted for this computer, for example in tests. */
export const httpsUrl = z.url().transform((text, context) => {
  const url = new URL(text);
  if (url.protocol === 'https:' || (url.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(url.hostname))) {
    return url.origin;
  }
  context.addIssue({ code: 'custom', message: 'Must start with https://' });
  return z.NEVER;
});

export const timestamp = z.iso.datetime();

/** A name that also works as a part of a hostname. */
export const resourceName = z
  .string()
  .regex(HOSTNAME_LABEL_PATTERN, 'Use 1 to 40 lowercase letters, digits or hyphens.');

export const problemSchema = z
  .object({
    type: z.string(),
    title: z.string(),
    status: z.number(),
    code: z.string(),
    detail: z.string(),
    errors: z.array(z.object({ field: z.string(), message: z.string() })).optional(),
    requestId: z.string(),
  })
  .meta({ id: 'Problem', description: 'An error. Search the logs for its requestId.' });

export type ProblemDetails = Omit<z.infer<typeof problemSchema>, 'type' | 'requestId'>;

export const noContent = z.null().describe('Done');

export const pageQuery = z.object({
  limit: z.coerce.number().int().min(1).max(MAX_OWNER_API_PAGE_ROWS).default(DEFAULT_OWNER_API_PAGE_ROWS),
  cursor: z.string().optional(),
});

export type PageQuery = z.output<typeof pageQuery>;

/** Builds the API page schema with typed items and a nullable next cursor. */
export function listOf<Item extends z.ZodType>(item: Item): PageSchema<Item> {
  return z.object({ items: z.array(item), nextCursor: z.string().nullable() });
}

/** The lists of one owner are short, so they are read completely and cut here. The cursor is the ID of the last item. */
export function toPage<Item extends { id: string }>(items: Item[], { limit, cursor }: PageQuery): Page<Item> {
  const start = cursor === undefined ? 0 : items.findIndex(({ id }) => id === cursor) + 1;
  const page = items.slice(start, start + limit);
  return { items: page, nextCursor: start + limit < items.length ? page.at(-1)!.id : null };
}
