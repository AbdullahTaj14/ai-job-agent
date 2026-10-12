import type { ApplicationMethod, ApplicationStatus } from "@/lib/applications/state";
import type { CandidateProfile } from "@/lib/resume/schema";

/** Row shapes for the tables the app reads. Kept by hand next to the migrations. */

export type PreferencesRow = {
  user_id: string;
  target_countries: string[];
  target_cities: { name: string; country: string; custom?: boolean }[];
  preferred_roles: string[];
  excluded_roles: string[];
  keywords: string[];
  excluded_keywords: string[];
  seniority: string[];
  work_modes: string[];
  employment_types: string[];
  remote_only: boolean;
  remote_worldwide: boolean;
  open_to_relocation: boolean;
  work_authorization: Record<string, string>;
  salary_min: number | null;
  salary_currency: string | null;
  date_filter: unknown;
  min_match_score: number;
  match_weights: Record<string, number>;
  learned_signals: { titleTokens?: Record<string, number>; companies?: Record<string, number> };
  timezone: string;
  daily_email_limit: number | null;
  daily_form_limit: number | null;
  daily_combined_limit: number | null;
  sending_hours_start: number | null;
  sending_hours_end: number | null;
  min_action_delay_seconds: number;
  max_browser_sessions: number;
  max_retry_attempts: number;
  strict_captcha_mode: boolean;
  automation_paused: boolean;
  emergency_stop: boolean;
  discovery_frequency: "manual" | "hourly" | "every_6h" | "daily";
  llm_provider: string | null;
  llm_model: string | null;
  llm_match_top_n: number;
  default_resume_id: string | null;
};

export type ResumeRow = {
  id: string;
  user_id: string;
  storage_path: string;
  original_filename: string;
  mime_type: string;
  size_bytes: number;
  sha256: string;
  label: string | null;
  is_default: boolean;
  extracted_text: string | null;
  extraction_method: "text" | "llm_document" | null;
  structured_profile: CandidateProfile | null;
  extraction_status: "uploaded" | "extracted" | "needs_ocr" | "analyzing" | "analyzed" | "failed";
  extraction_error: string | null;
  created_at: string;
};

export type ProfileRow = {
  id: string;
  user_id: string;
  source_resume_id: string | null;
  profile: CandidateProfile;
  search_profile: Record<string, unknown>;
  full_name: string | null;
  contact_email: string | null;
  headline: string | null;
  profile_version: number;
  completeness: number;
  confirmed_at: string | null;
  updated_at: string;
};

export type SourceRow = {
  id: string;
  user_id: string;
  provider: string;
  config_key: string;
  display_name: string | null;
  config: Record<string, unknown>;
  sync_state: Record<string, unknown>;
  active: boolean;
  last_sync_at: string | null;
  last_success_at: string | null;
  last_status: "ok" | "error" | "blocked" | "not_configured" | null;
  last_error: string | null;
  consecutive_failures: number;
  created_at: string;
};

export type JobRow = {
  id: string;
  source: string;
  external_id: string;
  source_url: string | null;
  canonical_url: string | null;
  dedupe_key: string;
  duplicate_of: string | null;
  title: string;
  company: string;
  company_key: string;
  company_website: string | null;
  location_text: string | null;
  country: string | null;
  region: string | null;
  city: string | null;
  work_mode: "remote" | "hybrid" | "onsite" | null;
  remote_scope: string | null;
  employment_type: string | null;
  experience_level: string | null;
  salary_min: number | null;
  salary_max: number | null;
  salary_currency: string | null;
  salary_period: string | null;
  description_text: string | null;
  required_skills: string[];
  preferred_skills: string[];
  application_method: "email" | "form" | "external" | "unknown";
  application_url: string | null;
  ats_provider: string | null;
  form_support: "supported" | "unsupported" | "unknown";
  contact_email: string | null;
  contact_email_status: "listed_in_posting" | "unverified" | null;
  contact_email_evidence: string | null;
  posted_at: string | null;
  discovered_at: string;
  last_verified_at: string;
  /** Set once the employer's own application page has been found behind a job-board link. */
  apply_resolved_at: string | null;
  status: "open" | "closed" | "expired" | "unknown";
  source_metadata: Record<string, unknown>;
};

export type MatchFactor = { score: number; weight: number; note: string };

export type JobFeedRow = Omit<JobRow, "id" | "status" | "duplicate_of" | "company_key" | "source_metadata"> & {
  user_id: string;
  match_id: string;
  job_id: string;
  job_status: JobRow["status"];
  score: number;
  deterministic_score: number;
  llm_score: number | null;
  factors: Record<string, MatchFactor | number>;
  matching: string[];
  missing: string[];
  concerns: string[];
  explanation: string | null;
  recommended_action: "apply" | "review" | "skip" | null;
  feedback: "relevant" | "not_relevant" | null;
  saved: boolean;
  excluded: boolean;
  applied_elsewhere: boolean;
  first_seen_at: string;
  scored_at: string;
  application_id: string | null;
  application_status: ApplicationStatus | null;
  application_method_used: ApplicationMethod | null;
  application_submitted_at: string | null;
  is_applied_or_in_flight: boolean;
};

export type ApplicationRow = {
  id: string;
  user_id: string;
  job_id: string;
  method: ApplicationMethod;
  status: ApplicationStatus;
  application_key: string;
  attempt_number: number;
  resume_id: string | null;
  cover_letter: string | null;
  unverified_recipient_ack: boolean;
  attention_reason: string | null;
  approved_at: string | null;
  submitted_at: string | null;
  confirmation_status: "none" | "provider_confirmed" | "page_confirmed" | "user_confirmed" | "unconfirmed";
  confirmation_evidence: Record<string, unknown>;
  notes: string | null;
  created_at: string;
  updated_at: string;
};

export type EmailRow = {
  id: string;
  application_id: string;
  user_id: string;
  recipient: string;
  subject: string;
  body: string;
  attachment_resume_id: string | null;
  idempotency_key: string;
  rfc822_message_id: string | null;
  gmail_message_id: string | null;
  gmail_thread_id: string | null;
  send_status: "draft" | "queued" | "sending" | "sent" | "failed" | "uncertain" | "skipped";
  attempt_count: number;
  last_attempt_at: string | null;
  last_error: string | null;
  sent_at: string | null;
  generated_model: string | null;
  edited_by_user: boolean;
  created_at: string;
};

export type FormRunRow = {
  id: string;
  application_id: string;
  user_id: string;
  provider: string | null;
  mode: "preflight" | "submit";
  run_status: "running" | "preflight_ready" | "preflight_blocked" | "submitted" | "unconfirmed" | "needs_attention" | "failed";
  phase: "started" | "filling" | "submit_clicked" | "verifying" | "done";
  field_mapping: unknown[];
  missing_fields: unknown[];
  validation_errors: string[];
  blockers: string[];
  submission_reference: string | null;
  confirmation_evidence: Record<string, unknown>;
  started_at: string;
  completed_at: string | null;
};

export type BatchRow = {
  id: string;
  user_id: string;
  batch_type: "email" | "form" | "form_preflight";
  status: "draft" | "approved" | "running" | "completed" | "cancelled";
  approved_at: string | null;
  started_at: string | null;
  completed_at: string | null;
  created_at: string;
};

export type BatchItemRow = {
  id: string;
  batch_id: string;
  user_id: string;
  application_id: string;
  status: "pending" | "processing" | "succeeded" | "failed" | "skipped" | "needs_attention" | "cancelled";
  attempt_count: number;
  next_attempt_at: string | null;
  locked_at: string | null;
  locked_by: string | null;
  last_error: string | null;
  result: Record<string, unknown>;
  created_at: string;
  updated_at: string;
};

export type ConnectionRow = {
  id: string;
  user_id: string;
  provider: "gmail";
  account_identity: string | null;
  scopes: string[];
  status: "connected" | "reauth_required" | "revoked" | "error";
  access_token_expires_at: string | null;
  last_error: string | null;
  connected_at: string;
};

export type SourceResult = {
  source_id: string;
  provider: string;
  label: string;
  status: "ok" | "error" | "blocked" | "not_configured" | "skipped";
  fetched: number;
  kept: number;
  new_jobs: number;
  error?: string;
  notes?: string[];
};

export type DiscoveryRunRow = {
  id: string;
  user_id: string;
  trigger: "manual" | "scheduled";
  status: "queued" | "running" | "completed" | "failed" | "cancelled";
  stage: string | null;
  source_results: SourceResult[];
  jobs_seen: number;
  jobs_new: number;
  jobs_matched: number;
  error: string | null;
  created_at: string;
  started_at: string | null;
  completed_at: string | null;
};

export type AnswerRow = {
  id: string;
  user_id: string;
  question_key: string;
  question_text: string | null;
  answer: string;
  sensitive: boolean;
  updated_at: string;
};

export type DailyUsage = {
  day_start: string;
  timezone: string;
  email_confirmed: number;
  form_confirmed: number;
  email_in_flight: number;
  form_in_flight: number;
  email_unconfirmed: number;
  form_unconfirmed: number;
  failed_today: number;
  email_used: number;
  form_used: number;
  daily_email_limit: number | null;
  daily_form_limit: number | null;
  daily_combined_limit: number | null;
  automation_paused: boolean;
  emergency_stop: boolean;
};

export type DashboardStats = {
  total_discovered: number;
  new_matching: number;
  saved: number;
  ready_to_apply: number;
  in_progress: number;
  emails_sent: number;
  forms_submitted: number;
  awaiting_confirmation: number;
  failed: number;
  needs_attention: number;
  interviews: number;
  offers: number;
  applications_this_week: number;
  usage: DailyUsage;
};
