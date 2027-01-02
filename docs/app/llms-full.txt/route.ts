import { i18n } from "@/lib/i18n";
import { docsLlms } from "@/lib/source";

export const dynamic = "force-static";

export async function GET() {
  return new Response(await docsLlms.full(i18n.defaultLanguage), {
    headers: { "Content-Type": "text/plain; charset=utf-8" },
  });
}
