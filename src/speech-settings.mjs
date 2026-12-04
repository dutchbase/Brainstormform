import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { configRoot, isAlive, sleep, writeJsonAtomic } from './session.mjs';
import { probeSpeech } from './speech.mjs';

export const speechActions = ['status', 'claim', 'accept', 'decline', 'release'];
const offerLifetime = 10 * 60 * 1000;

async function readSettings(file) {
  try {
    return JSON.parse(await fs.readFile(file, 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT') return {};
    throw error;
  }
}

function activeOffer(state) {
  return state.offer?.expiresAt > Date.now() ? state.offer : undefined;
}

async function updateSettings(file, update) {
  const root = path.dirname(file);
  await fs.mkdir(root, { recursive: true });
  const lock = file + '.lock';
  const owner = `${process.pid}-${randomUUID()}`;
  const candidate = await fs.mkdtemp(lock + '-');
  try {
    // An atomic rename cannot replace a nonempty directory. A stale owner
    // can be cleared by filename without removing another process's lock.
    await fs.writeFile(path.join(candidate, owner), '');
    const deadline = Date.now() + 2000;
    for (;;) {
      try {
        await fs.rename(candidate, lock);
        break;
      } catch (error) {
        if (!['EEXIST', 'ENOTEMPTY'].includes(error.code)) throw error;
      }
      const owners = await fs.readdir(lock).catch((error) => {
        if (error.code === 'ENOENT') return [];
        throw error;
      });
      for (const name of owners) {
        const pid = Number(name.split('-')[0]);
        if (pid > 0 && !isAlive(pid)) await fs.rm(path.join(lock, name), { force: true });
      }
      if (Date.now() >= deadline) throw new Error('speech_settings_busy');
      await sleep(20);
    }

    try {
      return await update(await readSettings(file));
    } finally {
      await fs.rm(path.join(lock, owner), { force: true });
      await fs.rmdir(lock).catch((error) => {
        if (!['ENOENT', 'ENOTEMPTY', 'EEXIST'].includes(error.code)) throw error;
      });
    }
  } finally {
    await fs.rm(candidate, { recursive: true, force: true });
  }
}

export async function speechSettings(action = 'status', offerId, options) {
  const file = path.join(configRoot(), 'speech.json');
  if (action === 'status' || action === 'claim') {
    const probe = await probeSpeech(options);
    const status = (state) => ({
      ...probe,
      installationPreference: state.installationPreference ?? 'unset',
      canOfferInstall: !probe.available && !state.installationPreference && !activeOffer(state),
    });
    if (action === 'status') {
      try {
        return status(await readSettings(file));
      } catch {
        return { ...status({}), canOfferInstall: false };
      }
    }
    return updateSettings(file, async (state) => {
      options?.signal?.throwIfAborted();
      const current = status(state);
      if (!current.canOfferInstall) return { ...current, claimed: false };
      const offer = { id: randomUUID(), expiresAt: Date.now() + offerLifetime };
      await writeJsonAtomic(file, { ...state, offer });
      return { ...current, canOfferInstall: false, claimed: true, offerId: offer.id, expiresAt: offer.expiresAt };
    });
  }

  if (!['accept', 'decline', 'release', 'reset'].includes(action)) throw new Error('invalid_speech_action');
  const result = await updateSettings(file, async (state) => {
    if (action !== 'reset' && (!offerId || activeOffer(state)?.id !== offerId)) {
      throw new Error('invalid_offer');
    }
    const { offer, ...next } = state;
    if (action === 'accept') next.installationPreference = 'accepted';
    if (action === 'decline') next.installationPreference = 'declined';
    if (action === 'reset') delete next.installationPreference;
    await writeJsonAtomic(file, next);
    return { installationPreference: next.installationPreference ?? 'unset' };
  });
  return action === 'reset' ? speechSettings('status', undefined, options) : result;
}
