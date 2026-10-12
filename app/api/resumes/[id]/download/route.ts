import { z } from "zod";
import { requireUserApi } from "@/lib/auth/dal";
import { HttpError, api } from "@/lib/http";
import { createClient } from "@/lib/supabase/server";

/** Hands out a one-minute signed URL for the caller's own resume. Resumes are never public. */
export const GET = api(async (_request: Request, ctx: RouteContext<"/api/resumes/[id]/download">) => {
  await requireUserApi();
  const { id } = await ctx.params;
  if (!z.uuid().safeParse(id).success) throw new HttpError(404, "Resume not found.");

  const supabase = await createClient();
  const { data: resume } = await supabase.from("resumes").select("storage_path, original_filename").eq("id", id).maybeSingle();
  if (!resume) throw new HttpError(404, "Resume not found.");

  const { data, error } = await supabase.storage
    .from("resumes")
    .createSignedUrl(resume.storage_path, 60, { download: resume.original_filename });
  if (error || !data?.signedUrl) throw new HttpError(502, "Could not create a download link.");
  return Response.redirect(data.signedUrl, 302);
});
