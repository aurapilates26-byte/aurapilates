import { listMemberOwnedPacks } from "@/lib/admin/member-owned-packs";
import { requireMemberSession } from "@/lib/require-member";

export async function GET() {
  const guard = await requireMemberSession();
  if ("error" in guard) return guard.error;

  const items = await listMemberOwnedPacks(guard.member.id);
  return Response.json({ items });
}
