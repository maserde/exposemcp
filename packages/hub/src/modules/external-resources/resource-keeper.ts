import type { ExternalResourceType } from '@exposemcp/hub/db/database.ts';
import type { ExternalResources } from '@exposemcp/hub/integrations/external-resource.ts';
import type { Logger } from 'pino';
import type { ExternalResourceRepository } from './external-resource-repository.ts';
import { externalResourcesLogEvents } from './external-resources-constants.ts';

export interface ResourceResult {
  status: ResourceStatus;
  id: string | null;
}

interface ResourceRepairOptions {
  repair: boolean;
}

interface CreatedResource {
  status: 'ok';
  id: string;
}

/**
 * - `ok`: the Hub created it, and it is as it should be.
 * - `external`: the owner or somebody else created it, and it already does what the Hub needs.
 * - `conflict`: something else uses this name.
 * - `changed`, `missing`: the Hub created it, but somebody changed or deleted it outside of the Hub.
 * - `not_created`: a step is still open or failed.
 */
export type ResourceStatus = 'ok' | 'external' | 'conflict' | 'changed' | 'missing' | 'not_created';

export interface WantedResource {
  type: ExternalResourceType;
  name: string;
  api: ExternalResources;
}

interface RemovableResource extends Omit<WantedResource, 'api'> {
  api: Pick<ExternalResources, 'delete'> & Partial<Pick<ExternalResources, 'find'>>;
}

/**
 * Creates and deletes resources at Cloudflare and WorkOS, and only its own ones (BE-18).
 *
 * The name is saved before the request, and the ID after it. So a retry recognizes a resource whose answer got lost,
 * and does not create it twice.
 */
export class ResourceKeeper {
  private readonly saved: ExternalResourceRepository;
  private readonly logger: Logger;

  constructor(saved: ExternalResourceRepository, logger: Logger) {
    this.saved = saved;
    this.logger = logger;
  }

  /** Only reads. */
  async check(wanted: WantedResource): Promise<ResourceResult> {
    const { type, name, api } = wanted;
    const [saved, found] = [await this.saved.find(wanted), await api.find(name)];
    if (!saved?.externalId) {
      if (!found) {
        return { status: 'not_created', id: null };
      }
      // Without a match, the tunnel is ours but not finished: its name is random and was saved before.
      const unfinished = saved && (type === 'tunnel' || (found.matches && found.name === name));
      return { status: unfinished ? 'not_created' : found.matches ? 'external' : 'conflict', id: found.id };
    }
    if (!found) {
      return { status: 'missing', id: null };
    }
    const isOurs = found.id === saved.externalId && found.matches;
    return { status: isOurs ? 'ok' : 'changed', id: found.id };
  }

  /** Creates what is missing. With `repair`, it also restores what somebody changed or deleted outside of the Hub. */
  async ensure(wanted: WantedResource, { repair }: ResourceRepairOptions): Promise<ResourceResult> {
    const { api } = wanted;
    const current = await this.check(wanted);
    if (current.status === 'not_created') {
      if (!current.id) {
        return this.create(wanted);
      }
      await api.restore?.(current.id);
      return this.finish(wanted, current.id);
    }
    if (!repair || (current.status !== 'missing' && current.status !== 'changed')) {
      return current;
    }
    // If ownership vanished during the provider lookup, stop before any vendor mutation or retry.
    const saved = await this.saved.find(wanted);
    if (!saved) {
      return { status: current.id === null ? 'not_created' : 'conflict', id: current.id };
    }
    if (current.id && current.id === saved.externalId) {
      if (api.restore) {
        await api.restore(current.id);
        return { status: 'ok', id: current.id };
      }
      await api.delete(current.id);
    }
    await this.saved.delete(wanted);
    return this.ensure(wanted, { repair: false });
  }

  /** Removes a tracked external resource and its ownership record, leaving untracked names alone. */
  async remove({ type, name, api }: RemovableResource): Promise<void> {
    const saved = await this.saved.find({ type, name });
    if (!saved) {
      return;
    }
    let id = saved.externalId;
    // For obsolete OAuth resources a name alone cannot prove the owner did not create the entry.
    if (!id && api.find) {
      // The answer to the last request got lost, so it is not known if the resource exists.
      const found = await api.find(name);
      id = found?.matches && found.name === name ? found.id : null;
    }
    if (id) {
      await api.delete(id);
    }
    await this.saved.delete(saved);
    this.logger.info(
      { event: externalResourcesLogEvents.externalResourceDeleted.event, type, name, externalId: id },
      externalResourcesLogEvents.externalResourceDeleted.message,
    );
  }

  /** Records ownership before creating the resource so a later retry can recover an uncertain result. */
  private async create(wanted: WantedResource): Promise<CreatedResource> {
    const { type, name, api } = wanted;
    await this.saved.save({ type, name, externalId: null });
    try {
      return await this.finish(wanted, await api.create(name));
    } catch (error) {
      // The service refused the request, so nothing was created. After other errors, this is not known.
      if (type !== 'tunnel' && isRefused(error)) {
        await this.saved.delete(wanted);
      }
      throw error;
    }
  }

  /** Saves the external resource ID and reports successful creation to the caller. */
  private async finish({ type, name }: WantedResource, id: string): Promise<CreatedResource> {
    await this.saved.save({ type, name, externalId: id });
    this.logger.info(
      { event: externalResourcesLogEvents.externalResourceCreated.event, type, name, externalId: id },
      externalResourcesLogEvents.externalResourceCreated.message,
    );
    return { status: 'ok' as const, id };
  }
}

/** Recognizes client-side refusals while treating request timeouts as uncertain outcomes. */
function isRefused(error: unknown): boolean {
  const { status } = error as { status?: unknown };
  return typeof status === 'number' && status >= 400 && status < 500 && status !== 408;
}
