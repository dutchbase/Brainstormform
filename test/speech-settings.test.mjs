import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';

const cli = fileURLToPath(new URL('../bin/brainstormform', import.meta.url));
const mcpSource = new URL('../src/mcp.mjs', import.meta.url).href;
const run = promisify(execFile);

test('CLI and MCP share one installation offer across processes', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'bf-speech-settings-'));
  const env = { ...process.env, XDG_CONFIG_HOME: root, XDG_RUNTIME_DIR: root, PATH: root };
  const command = async (...args) => JSON.parse((await run(process.execPath, [cli, ...args], { env })).stdout);
  const speech = (...args) => command('speech', ...args);
  let sessionId;
  t.after(async () => {
    if (sessionId) await command('stop', sessionId).catch(() => {});
    await fs.rm(root, { recursive: true, force: true });
  });
  const mcp = async (action, offerId) => {
    const script = `
      import { handle } from ${JSON.stringify(mcpSource)};
      const [action, offerId] = process.argv.slice(1);
      const response = await handle({
        id: 1, method: 'tools/call',
        params: { name: 'speech_settings', arguments: { action, offerId } },
      });
      console.log(response.result.content[0].text);
    `;
    const args = offerId ? [action, offerId] : [action];
    return JSON.parse((await run(process.execPath, ['--input-type=module', '-e', script, ...args], { env })).stdout);
  };

  const file = path.join(root, 'brainstormform', 'speech.json');
  const staleLock = file + '.lock';
  await fs.mkdir(staleLock, { recursive: true });
  await fs.writeFile(path.join(staleLock, '2147483647-stale'), '');
  const [cliClaim, mcpClaim] = await Promise.all([speech('claim'), mcp('claim')]);
  const claims = [cliClaim, mcpClaim].filter((result) => result.offerId);
  assert.equal(claims.length, 1);
  const abandoned = claims[0].offerId;
  const state = JSON.parse(await fs.readFile(file, 'utf8'));
  state.offer.expiresAt = Date.now() - 1;
  await fs.writeFile(file, JSON.stringify(state));
  const next = await mcp('claim');
  assert.ok(next.offerId);
  assert.notEqual(next.offerId, abandoned);
  await assert.rejects(speech('accept', abandoned), /invalid_offer/);

  await speech('decline', next.offerId);
  await command('profile', 'clear');
  const declined = await mcp('status');
  assert.equal(declined.installationPreference, 'declined');
  assert.equal(declined.canOfferInstall, false);
  assert.equal((await speech('claim')).offerId, undefined);

  const info = await command('ask', '--no-open', '--preset', 'profile');
  sessionId = info.sessionId;
  assert.ok(info.sessionId && info.url && info.pid);
  assert.equal(info.speech.installationPreference, 'declined');
  const models = path.join(path.dirname(file), 'models');
  await fs.mkdir(models);
  await fs.writeFile(path.join(models, 'ggml-base.bin'), 'test model');
  const converter = path.join(root, 'ffmpeg');
  await fs.writeFile(converter, `#!${process.execPath}
process.stdin.resume();
process.stdin.on('end', () => process.stdout.write(Buffer.alloc(32000, 1)));
`, { mode: 0o700 });
  await fs.writeFile(path.join(root, 'whisper-cli'), `#!${process.execPath}
process.stdin.resume();
process.stdin.on('end', () => console.log('test transcription'));
`, { mode: 0o700 });
  const manuallyInstalled = await mcp('status');
  assert.equal(manuallyInstalled.available, true);
  assert.equal(manuallyInstalled.installationPreference, 'declined');
  assert.equal(manuallyInstalled.canOfferInstall, false);
  await fs.rm(converter);

  const reset = await fetch(info.url + '/api/speech/reset', {
    method: 'POST', headers: { Origin: new URL(info.url).origin },
  });
  assert.equal(reset.status, 200);
  assert.equal((await reset.json()).speech.installationPreference, 'unset');
  assert.equal((await speech('status')).canOfferInstall, true);
  const released = await speech('claim');
  await mcp('release', released.offerId);
  await assert.rejects(speech('decline', released.offerId), /invalid_offer/);
  const accepted = await speech('claim');
  assert.equal((await mcp('accept', accepted.offerId)).installationPreference, 'accepted');
  assert.equal((await speech('status')).canOfferInstall, false);
});
