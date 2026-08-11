// Lock screen control plane. Four verbs on one route, because they are one
// state machine and splitting them across files only spreads the reasoning out:
//
//   GET                     -> current status (what the lock screen polls)
//   POST { action: 'unlock-face' | 'unlock-passphrase' | 'lock' | 'enroll' | 'clear' }
//
// Everything under /api/os/lock/ is EXEMPT from the server-side lock gate in
// server.js — it has to be, it is the way out. That makes this the one route
// reachable while locked, so each action below is responsible for its own
// authorization: unlock-* prove identity, and enroll/clear require the existing
// passphrase.
import {
  lockStatus, lockNow, verifyFace, verifyPassphrase, enroll, clearEnrollment,
} from '@/backend/os/lock';
import { jsonControlPlane } from '@/lib/http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET() {
  return jsonControlPlane(lockStatus());
}

export async function POST(req) {
  let body;
  try {
    body = await req.json();
  } catch {
    return jsonControlPlane({ error: 'Invalid JSON body.' }, { status: 400 });
  }

  switch (body?.action) {
    case 'unlock-face': {
      // The browser sends a signature (an array of numbers), never an image.
      // No frame from the camera ever reaches the server or the disk.
      const result = verifyFace(body.signature);
      return jsonControlPlane({ ...result, status: lockStatus() });
    }

    case 'unlock-passphrase': {
      const ok = verifyPassphrase(body.passphrase);
      return jsonControlPlane({ ok, status: lockStatus() });
    }

    case 'lock': {
      lockNow('manual');
      return jsonControlPlane({ ok: true, status: lockStatus() });
    }

    case 'enroll': {
      const result = enroll({
        frames: body.frames,
        passphrase: body.passphrase,
        currentPassphrase: body.current_passphrase,
      });
      return jsonControlPlane(
        { ...result, status: lockStatus() },
        { status: result.ok ? 200 : 400 }
      );
    }

    case 'clear': {
      const result = clearEnrollment(body.passphrase);
      return jsonControlPlane(
        { ...result, status: lockStatus() },
        { status: result.ok ? 200 : 400 }
      );
    }

    default:
      return jsonControlPlane({ error: 'Unknown action.' }, { status: 400 });
  }
}
