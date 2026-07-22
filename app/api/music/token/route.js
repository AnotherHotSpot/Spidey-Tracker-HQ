import { isConfigured, developerToken } from '@/backend/lib/music-token';
import { json } from '@/lib/http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET() {
  if (!isConfigured()) {
    return json({
      configured: false,
      hint: 'Add APPLE_MUSIC_TEAM_ID, APPLE_MUSIC_KEY_ID and APPLE_MUSIC_PRIVATE_KEY_PATH to .env.',
    });
  }
  try {
    return json({ configured: true, token: developerToken() });
  } catch (e) {
    return json(
      { configured: true, error: 'Could not sign developer token: ' + e.message },
      { status: 500 }
    );
  }
}
