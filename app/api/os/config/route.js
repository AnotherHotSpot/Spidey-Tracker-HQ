// Jarvis Settings: the live-editable knobs (persona sliders, voice, and the
// capability switches). Only allow-listed keys in EDITABLE can change; arming
// command exec needs an explicit confirm; every change is audited to os_events.
// Changes take effect on the next agent turn (config is read fresh) — no restart.
import { getEditableConfig, setConfigValue, EDITABLE } from '@/backend/os/config';
import { emit } from '@/backend/os/events';
import { jsonControlPlane, body } from '@/lib/http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET() {
  return jsonControlPlane(getEditableConfig());
}

export async function PATCH(req) {
  const { path, value, confirm } = await body(req);
  const spec = EDITABLE[path];
  if (!spec) return jsonControlPlane({ error: `'${path}' is not an editable setting.` }, { status: 400 });
  // Arming a dangerous capability (arbitrary command execution) requires an
  // explicit confirm, so a forged or stray request can't silently grant the
  // shell. Turning it OFF never needs confirmation.
  if (spec.danger && value === true && confirm !== true) {
    return jsonControlPlane(
      { error: 'Confirmation required to arm this capability.', requires_confirmation: true },
      { status: 428 }
    );
  }
  // setConfigValue validates the value against the knob's type (boolean/int
  // range) and throws a clear message on a bad one, which we surface as a 400.
  try {
    setConfigValue(path, value);
  } catch (e) {
    return jsonControlPlane({ error: e.message }, { status: 400 });
  }
  // Append-only audit: every capability change is visible at /os/events.
  emit({ source: 'system', kind: 'config.changed', actor: 'user', payload: { path, value } });
  return jsonControlPlane(getEditableConfig());
}
