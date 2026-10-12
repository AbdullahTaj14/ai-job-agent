import { randomUUID } from "node:crypto";
import { requireUserApi } from "@/lib/auth/dal";
import { sha256Hex } from "@/lib/crypto";
import { HttpError, api, enforceRateLimit } from "@/lib/http";
import { MAX_RESUME_BYTES, RESUME_TYPES, ResumeFileError, extractResumeText } from "@/lib/resume/extract";
import { createClient } from "@/lib/supabase/server";

export const maxDuration = 60;

/**
 * Step 1 of resume intake: validate the file, store it privately, and extract
 * its text. AI analysis is a separate request so the UI can show each real step.
 */
export const POST = api(async (request: Request) => {
  const user = await requireUserApi();
  await enforceRateLimit("resume_upload", 12, 3600);

  const length = Number(request.headers.get("content-length") ?? "0");
  if (length > MAX_RESUME_BYTES + 64 * 1024) throw new HttpError(413, "The file is larger than 8 MB.");

  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    throw new HttpError(400, "Upload a file using the form.");
  }
  const file = form.get("file");
  if (!(file instanceof File)) throw new HttpError(400, "No file was uploaded.");
  if (file.size > MAX_RESUME_BYTES) throw new HttpError(413, "The file is larger than 8 MB.");

  const buffer = Buffer.from(await file.arrayBuffer());
  // Keep only the base name; the stored object name is generated, never taken from the upload.
  const filename = (file.name.split(/[\\/]/).pop() ?? "resume").replace(/[\u0000-\u001f]/g, "").slice(0, 150) || "resume";

  let extracted;
  try {
    extracted = await extractResumeText(buffer, filename);
  } catch (err) {
    if (err instanceof ResumeFileError) throw new HttpError(422, err.message, "invalid_file");
    throw err;
  }

  const supabase = await createClient();
  const sha256 = sha256Hex(buffer);
  const { data: duplicate } = await supabase.from("resumes").select("id, extraction_status").eq("sha256", sha256).maybeSingle();
  if (duplicate) {
    return Response.json({ resume: duplicate, duplicate: true, needsOcr: duplicate.extraction_status === "needs_ocr" });
  }

  const storagePath = `${user.id}/${randomUUID()}.${extracted.kind}`;
  const mimeType = RESUME_TYPES[extracted.kind];
  const upload = await supabase.storage.from("resumes").upload(storagePath, buffer, { contentType: mimeType, upsert: false });
  if (upload.error) throw new HttpError(502, "The file could not be stored. Check that the storage migration has been applied.");

  const { count } = await supabase.from("resumes").select("id", { count: "exact", head: true });
  const { data: resume, error } = await supabase
    .from("resumes")
    .insert({
      user_id: user.id,
      storage_path: storagePath,
      original_filename: filename,
      mime_type: mimeType,
      size_bytes: buffer.length,
      sha256,
      is_default: (count ?? 0) === 0,
      extracted_text: extracted.text || null,
      extraction_method: extracted.needsOcr ? null : "text",
      extraction_status: extracted.needsOcr ? "needs_ocr" : "extracted",
    })
    .select("id, extraction_status, original_filename")
    .single();
  if (error || !resume) {
    await supabase.storage.from("resumes").remove([storagePath]);
    throw new HttpError(500, "The resume could not be saved.");
  }

  await supabase.from("audit_logs").insert({
    user_id: user.id,
    action: "resume.uploaded",
    resource_type: "resume",
    resource_id: resume.id,
    metadata: { kind: extracted.kind, size_bytes: buffer.length, pages: extracted.pages, needs_ocr: extracted.needsOcr },
  });

  return Response.json({ resume, duplicate: false, needsOcr: extracted.needsOcr, characters: extracted.text.length });
});
