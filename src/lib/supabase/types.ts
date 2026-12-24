export type Json =
  | string
  | number
  | boolean
  | null
  | { [key: string]: Json | undefined }
  | Json[];

export type McpDocumentRenderRow = {
  id: string;
  workspace_id: string;
  creator_id: string;
  created_at: string;
  expires_at: string;
  source_sha256: string;
  intent_hash: string;
  title: string;
  paper: "a4" | "letter";
  sign_in_order: boolean;
  roles: { id: string; label: string; kind: "signer" | "copy" }[];
  fields: {
    id: string; type: import("@/lib/data/types").FieldType; signerId: string; label: string; required: boolean;
    rect: { page: number; x: number; y: number; width: number; height: number };
  }[];
  warnings: { code: string; severity: "warning"; message: string; line?: number; text?: string }[];
  page_count: number;
  byte_size: number;
  pdf_sha256: string;
};

export type WorkspaceRow = {
  created_by_clerk_user_id?: string | null;
  id: string;
  clerk_org_id: string;
  timezone: string;
  timezone_initialized_at: string | null;
  company_address: string | null;
  company_number: string | null;
  created_at: string;
};

export type AgreementUsageRow = {
  timezone: string;
  daily_limit: number;
  monthly_limit: number;
  daily_count: number;
  monthly_count: number;
  daily_reset_at: string;
  monthly_reset_at: string;
  month_start: string;
  has_sent: boolean;
};

export type WorkspaceMemberRow = {
  id: string;
  workspace_id: string;
  clerk_user_id: string;
  saved_signature_style: import("../domain/signature-styles").SignatureStyle | null;
  saved_signature_picked_at: string | null;
  add_self_as_signer_by_default: boolean;
  created_at: string;
};

type AgreementChild = { workspace_id: string; agreement_id: string };

export type DocumentRow = {
  id: string;
  workspace_id: string;
  uploaded_by: string;
  file_name: string;
  original_pdf_available?: boolean;
  original_file_name: string | null;
  page_count: number;
  byte_size: number;
  sha256: string;
  created_at: string;
};

export type FolderRow = {
  id: string;
  workspace_id: string;
  parent_id: string | null;
  name: string;
  updated_at: string;
};

export type LibraryDocumentRow = {
  id: string;
  workspace_id: string;
  folder_id: string | null;
  version_id: string;
  name: string;
  original_name: string;
  extension: "pdf" | "doc" | "docx";
  page_count: number;
  byte_size: number;
  sha256: string;
  updated_at: string;
  deleted_at: string | null;
};

export type TemplateRow = {
  id: string;
  workspace_id: string;
  author_id: string;
  author_name: string;
  editor_name: string;
  folder_id: string | null;
  save_folder_id: string | null;
  name: string;
  format: "pdf" | "markdown";
  language: string | null;
  file_name: string | null;
  original_name: string | null;
  page_count: number | null;
  byte_size: number | null;
  sha256: string | null;
  definition: Json;
  revision: number;
  used_count: number;
  last_used_at: string | null;
  created_at: string;
  updated_at: string;
};

export type PdfTemplateRow = TemplateRow & {
  format: "pdf";
  language: string;
  file_name: string;
  page_count: number;
  byte_size: number;
  sha256: string;
};

export type MarkdownTemplateVersionRow = {
  workspace_id: string;
  template_id: string;
  version: number;
  author_id: string;
  name: string;
  source: string;
  definition: Json;
  warnings: McpDocumentRenderRow["warnings"];
  created_at: string;
};

type MarkdownTemplateSaveRequestRow = {
  workspace_id: string;
  member_id: string;
  request_id: string;
  template_id: string;
  version: number;
  intent_hash: string;
};

export type AgreementRow = {
  source_template_id?: string | null;
  sender_values?: Json;
  template_base_document_id?: string | null;
  folder_id?: string | null;
  library_document_id?: string | null;
  id: string;
  reference: string;
  workspace_id: string;
  sender_id: string;
  document_id: string;
  title: string;
  subject: string;
  message: string;
  is_sample: boolean;
  sign_in_order?: boolean;
  status: import("../data/types").AgreementStatus;
  revision: number;
  created_at: string;
  sent_at: string | null;
  completion_event_id: string | null;
  completion_started_at: string | null;
  completion_retry_at?: string | null;
  completed_at: string | null;
  signed_pdf_sha256: string | null;
  signed_pdf_byte_size: number | null;
  certificate_required?: boolean;
  certificate_sha256?: string | null;
  certificate_byte_size?: number | null;
  combined_byte_size?: number | null;
  finish_download_token_hash: string | null;
  finish_download_expires_at: string | null;
  closed_at?: string | null;
  closed_by_name?: string | null;
  copied_from_id?: string | null;
  expires_at?: string | null;
  deadline_days?: number;
  reminder_days?: number;
};

export type SignerRow = AgreementChild & {
  id: string;
  position: number;
  member_id: string | null;
  name: string | null;
  email: string | null;
  display_email: string | null;
  color_slot: 1 | 2 | 3 | 4;
  token_hash: string | null;
  signed_at: string | null;
  signed_member_identity?: { id: string; name: string; email: string } | null;
  adopted_style: WorkspaceMemberRow["saved_signature_style"];
  drawn_adoption: import("../domain/drawn-signature").DrawnAdoption | null;
  identity_version?: number;
  link_seed?: string | null;
  invited_at?: string | null;
  bounced_at?: string | null;
  last_reminder_at?: string | null;
  last_manual_reminder_at?: string | null;
};

export type CopyRecipientRow = AgreementChild & {
  requested_by_member_id?: string | null;
  id: string;
  position: number;
  name: string | null;
  email: string;
  display_email: string | null;
};

export type FieldRow = AgreementChild & {
  id: string;
  position: number;
  signer_id: string;
  type: import("../data/types").FieldType;
  label: string | null;
  required: boolean;
  page: number;
  x: number;
  y: number;
  width: number;
  height: number;
  value: string | boolean | null;
  filled_at: string | null;
};

export type SigningDraftRow = AgreementChild & {
  signer_id: string;
  identity_version?: number;
  revision: number;
  field_values: { [key: string]: string | boolean };
  adopted_style: SignerRow["adopted_style"];
  drawn_adoption: SignerRow["drawn_adoption"];
};
export type EventRow = AgreementChild & {
  id: string;
  kind: import("../data/types").AgreementEventKind;
  signer_id: string | null;
  at: string;
  ip: string | null;
  user_agent: string | null;
  actor_method: import("../data/agreement-evidence").EvidenceIdentification;
  actor_member_id: string | null;
  consent_version: number | null;
  field_id: string | null;
  field_type: FieldRow["type"] | null;
  field_label: string | null;
  field_page: number | null;
  field_source: "save" | "finish" | "legacy_commit" | null;
  signature_adoption: import("../domain/drawn-signature").SignatureAdoptionEvidence | null;
  email_receipt_id: string | null;
  email_kind: Exclude<OutboxRow["kind"], "usage_notice" | "abuse_report"> | null;
  email_member_id: string | null;
  email_copy_recipient_id: string | null;
  provider_message_id: string | null;
  requested_copy_recipient_id?: string | null;
  signing_order_names?: string[] | null;
  closure_reason?: string | null;
  seal_time_source?: "tsa" | "clock" | null;
  sealed_at?: string | null;
  identity_version?: number;
  signer_name?: string | null;
  signer_email?: string | null;
  previous_name?: string | null;
  previous_email?: string | null;
  previous_sender_member_id?: string | null;
};

export type OutboxRow = Omit<AgreementChild, "agreement_id"> & {
  agreement_id: string | null;
  id: string;
  event_id: string | null;
  signer_id: string | null;
  kind: "signing_request" | "signer_signed" | "completion" | "agreement_declined" | "agreement_voided" |
    "signing_reminder" | "agreement_expired" | "invitation_bounced" | "usage_notice" | "abuse_report";
  member_id: string | null;
  copy_recipient_id: string | null;
  download_token_hash: string | null;
  download_expires_at: string | null;
  status: "held" | "pending" | "sending" | "sent" | "failed";
  message: Json;
  mailbox_message: Json;
  attempts: number;
  handoff_claim_token?: string | null;
  next_at: string;
  claim_token: string | null;
  claimed_at: string | null;
  sent_at: string | null;
  provider_message_id: string | null;
  last_failure: string | null;
  identity_version?: number;
};

export type ClaimedEmail = {
  id: string;
  claim_token: string;
  claimed_at: string;
  attempts: number;
  unanswered: boolean;
  message: Json;
  recipient_email: string | null;
};

export type ErasureJob = {
  id: string;
  workspace_id: string;
  paths: string[];
  clerk_org_id: string | null;
  clerk_org_hash: string | null;
  next_at: string;
  resweep_at: string | null;
};

type Table<Row, Insert = Partial<Row>> = {
  Row: Row;
  Insert: Insert;
  Update: Partial<Row>;
  Relationships: [];
};

type WorkspaceCorrectionUsageRow = { workspace_id: string; corrected_at: string; event_id: string };
type AbuseLimits = {
  daily_upload_limit: number;
  word_conversion_limit: number;
  document_storage_limit_bytes: number;
  daily_messages_per_recipient_limit: number;
  daily_external_message_limit: number;
};

type AgreementActor = { p_workspace_id: string; p_member_id: string; p_agreement_id: string };
type OutboxActor = AgreementActor | { p_workspace_id: string; p_member_id: null; p_agreement_id: null };
type EventContext = { p_ip: string | null; p_user_agent: string | null };
export type SignerScope = { p_workspace_id: string; p_agreement_id: string; p_signer_id: string };
type SignerIdentity = { p_identity_version?: number };
export type ClaimedAgreementUpdate = Pick<OutboxRow, "id" | "message" | "kind" | "event_id" | "signer_id" |
  "member_id" | "copy_recipient_id"> & Pick<ClaimedEmail, "claim_token" | "claimed_at" | "attempts" | "unanswered">;

/**
 * Hand-written overlay until `supabase gen types typescript` is regenerated
 * against the applied development schema.
 */
export type Database = {
  __InternalSupabase: {
    PostgrestVersion: "12";
  };
  public: {
    Tables: {
      signup_source_counts: Table<{ day: string; source: string; count: number }>;
      mcp_document_renders: Table<McpDocumentRenderRow>;
      mcp_send_requests: Table<{
        workspace_id: string; member_id: string; request_id: string; intent_hash: string;
        agreement_id: string; draft_revision: number; sent_at: string | null;
      }>;
      mcp_call_log: Table<{
        http_method: string; rpc_method: string | null; protocol_version: string | null; method_header: string | null;
        tool: string | null; client: string | null; status: number; outcome: string; duration_ms: number;
      }>;
      agreement_limit_defaults: Table<{
        singleton: boolean; daily_limit: number; monthly_limit: number;
        daily_recipient_limit: number; daily_completed_copy_limit: number;
      } & AbuseLimits>;
      workspace_agreement_limits: Table<{
        workspace_id: string; daily_limit: number | null; monthly_limit: number | null; pause_reason: string | null;
        daily_recipient_limit: number | null; daily_completed_copy_limit: number | null;
      } & { [Key in keyof AbuseLimits]: number | null }>;
      erasure_jobs: Table<ErasureJob>;
      abuse_reports: Table<AgreementChild & { id: string; reason: string; created_at: string; reviewed_at: string | null }>;
      documents: Table<DocumentRow, Omit<DocumentRow, "created_at">>;
      folders: Table<FolderRow>;
      library_documents: Table<LibraryDocumentRow>;
      templates: Table<TemplateRow>;
      markdown_template_versions: Table<MarkdownTemplateVersionRow>;
      markdown_template_save_requests: Table<MarkdownTemplateSaveRequestRow>;
      agreements: Table<AgreementRow>;
      agreement_signers: Omit<Table<SignerRow>, "Relationships"> & {
        Relationships: [{
          foreignKeyName: "agreement_signers_workspace_id_agreement_id_fkey";
          columns: ["workspace_id", "agreement_id"];
          isOneToOne: false;
          referencedRelation: "agreements";
          referencedColumns: ["workspace_id", "id"];
        }];
      };
      agreement_copy_recipients: Table<CopyRecipientRow>;
      agreement_fields: Table<FieldRow>;
      agreement_signing_drafts: Table<SigningDraftRow>;
      agreement_events: Table<EventRow>;
      email_outbox: Table<OutboxRow>;
      revoked_signing_links: Table<AgreementChild & { token_hash: string }>;
      workspace_correction_usage: Omit<Table<WorkspaceCorrectionUsageRow, WorkspaceCorrectionUsageRow>, "Relationships"> & {
        Relationships: [{
          foreignKeyName: "workspace_correction_usage_workspace_id_fkey";
          columns: ["workspace_id"];
          isOneToOne: false;
          referencedRelation: "workspaces";
          referencedColumns: ["id"];
        }];
      };
      workspaces: {
        Row: WorkspaceRow;
        Insert: {
          id?: string;
          clerk_org_id: string;
          timezone?: string;
          company_address?: string | null;
          company_number?: string | null;
          created_at?: string;
        };
        Update: {
          id?: string;
          clerk_org_id?: string;
          timezone?: string;
          company_address?: string | null;
          company_number?: string | null;
          created_at?: string;
        };
        Relationships: [];
      };
      workspace_members: {
        Row: WorkspaceMemberRow;
        Insert: {
          id?: string;
          workspace_id: string;
          clerk_user_id: string;
          saved_signature_style?: WorkspaceMemberRow["saved_signature_style"];
          saved_signature_picked_at?: string | null;
          add_self_as_signer_by_default?: boolean;
          created_at?: string;
        };
        Update: {
          id?: string;
          workspace_id?: string;
          clerk_user_id?: string;
          saved_signature_style?: WorkspaceMemberRow["saved_signature_style"];
          saved_signature_picked_at?: string | null;
          add_self_as_signer_by_default?: boolean;
          created_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "workspace_members_workspace_id_fkey";
            columns: ["workspace_id"];
            isOneToOne: false;
            referencedRelation: "workspaces";
            referencedColumns: ["id"];
          },
        ];
      };
    };
    Views: {
      abuse_report_subjects: {
        Row: AgreementChild;
        Relationships: [];
      };
      deliverable_email_outbox: {
        Row: Pick<OutboxRow, "id" | "workspace_id" | "agreement_id" | "status" | "next_at" | "claimed_at" | "claim_token">;
        Relationships: [];
      };
    };
    Functions: {
      spend_mcp_render_budget: {
        Args: { p_workspace_id: string; p_bucket_key: string; p_limit: number };
        Returns: number;
      };
      register_mcp_document_render: {
        Args: { p_render: Omit<McpDocumentRenderRow, "created_at" | "expires_at">; p_lifetime_seconds: number };
        Returns: McpDocumentRenderRow;
      };
      start_mcp_render_agreement: {
        Args: Omit<AgreementActor, "p_agreement_id"> & EventContext & {
          p_request_id: string; p_intent_hash: string; p_document: Json; p_draft: Json;
        };
        Returns: AgreementRow;
      };
      save_markdown_template_version: {
        Args: {
          p_workspace_id: string; p_member_id: string; p_edit_all: boolean; p_author_name: string;
          p_template_id: string | null; p_request_id: string; p_intent_hash: string; p_name: string;
          p_source: string; p_definition: Json; p_warnings: MarkdownTemplateVersionRow["warnings"];
        };
        Returns: MarkdownTemplateVersionRow;
      };
      start_mcp_markdown_template_agreement: {
        Args: Omit<AgreementActor, "p_agreement_id"> & EventContext & {
          p_request_id: string; p_intent_hash: string; p_document: Json; p_draft: Json;
          p_template_id: string; p_template_version: number;
        };
        Returns: AgreementRow;
      };
      start_markdown_template_agreement: {
        Args: Omit<AgreementActor, "p_agreement_id"> & EventContext & {
          p_document: Json; p_draft: Json; p_template_id: string; p_template_version: number; p_folder_id: string | null;
        };
        Returns: AgreementRow;
      };
      spend_mcp_budget: {
        Args: { p_scope: string; p_key: string };
        Returns: number;
      };
      prune_mcp_records: { Args: Record<never, never>; Returns: undefined };
      start_mcp_template_agreement: {
        Args: Omit<AgreementActor, "p_agreement_id"> & EventContext & {
          p_request_id: string; p_intent_hash: string; p_template_id: string; p_template_revision: number;
          p_document_id: string; p_draft: Json; p_values: Json;
        };
        Returns: AgreementRow;
      };
      send_mcp_template_agreement: {
        Args: AgreementActor & EventContext & {
          p_request_id: string; p_revision: number; p_pdf_id: string | null; p_byte_size: number | null;
          p_sha256: string | null; p_deliveries: Json; p_deadline_days: number; p_reminder_days: number;
        };
        Returns: AgreementRow;
      };
      erase_agreement: {
        Args: AgreementActor & { p_org_role: string; p_confirmed: boolean };
        Returns: boolean;
      };
      workspace_export_fingerprint: {
        Args: { p_workspace_id: string };
        Returns: string;
      };
      record_workspace_final_export: {
        Args: { p_workspace_id: string; p_member_id: string; p_fingerprint: string };
        Returns: boolean;
      };
      begin_workspace_erasure: {
        Args: { p_workspace_id: string; p_member_id: string; p_org_role: string; p_clerk_org_id: string };
        Returns: boolean;
      };
      record_abuse_report: {
        Args: { p_agreement_id: string; p_reason: string; p_message: Json };
        Returns: boolean;
      };
      stale_upload_objects: {
        Args: Record<never, never>;
        Returns: string[];
      };
      admit_document_upload: {
        Args: { p_workspace_id: string; p_upload_id: string | null; p_conversion_slot: number };
        Returns: undefined;
      };
      assert_document_storage_allowed: {
        Args: { p_workspace_id: string };
        Returns: undefined;
      };
      admit_external_email: {
        Args: { p_workspace_id: string; p_agreement_id: string; p_receipt_id: string; p_claim_token: string; p_address_hash: string | null };
        Returns: "allowed" | "held" | "stale";
      };
      read_workspace_agreement_usage: {
        Args: { p_workspace_id: string; p_at?: string };
        Returns: AgreementUsageRow;
      };
      expand_usage_notice: {
        Args: { p_workspace_id: string; p_agreement_id: string; p_receipt_id: string; p_claim_token: string; p_recipients: Json };
        Returns: boolean;
      };
      edit_library_folder: {
        Args: { p_workspace_id: string; p_member_id: string; p_operation: string; p_id: string | null;
          p_parent_id: string | null; p_name: string | null };
        Returns: FolderRow;
      };
      start_template_agreement: {
        Args: Omit<AgreementActor, "p_agreement_id"> & EventContext & {
          p_template_id: string; p_template_revision: number; p_document_id: string; p_replacement: boolean;
          p_folder_override: boolean; p_folder_id: string | null; p_draft: Json; p_values: Json;
        };
        Returns: AgreementRow;
      };
      update_template_agreement_draft: {
        Args: AgreementActor & EventContext & {
          p_revision: number; p_folder_override: boolean; p_folder_id: string | null; p_draft: Json; p_values: Json;
        };
        Returns: AgreementRow;
      };
      send_template_agreement: {
        Args: AgreementActor & EventContext & {
          p_revision: number; p_pdf_id: string; p_byte_size: number; p_sha256: string; p_deliveries: Json;
          p_deadline_days: number; p_reminder_days: number;
        };
        Returns: AgreementRow;
      };
      save_filed_agreement_draft: {
        Args: Omit<AgreementActor, "p_agreement_id"> & EventContext & {
          p_agreement_id: string | null; p_revision: number | null; p_draft: Json; p_folder_id: string | null;
        };
        Returns: AgreementRow;
      };
      start_library_agreement: {
        Args: Omit<AgreementActor, "p_agreement_id"> & EventContext & {
          p_source_id: string; p_version_id: string; p_document_id: string; p_draft: Json;
        };
        Returns: AgreementRow;
      };
      move_filed_agreement: {
        Args: AgreementActor & { p_folder_id: string | null };
        Returns: AgreementRow;
      };
      take_over_agreement: {
        Args: AgreementActor & EventContext & { p_org_role: string; p_previous_sender_id: string };
        Returns: undefined;
      };
      initialize_workspace_timezone: {
        Args: { p_workspace_id: string; p_member_id: string; p_timezone: string };
        Returns: string;
      };
      record_signer_activity: {
        Args: SignerScope & EventContext & SignerIdentity & {
          p_kind: "opened" | "consented"; p_actor_member_id: string | null; p_consent_version?: number;
        };
        Returns: undefined;
      };
      save_signing_draft: {
        Args: SignerScope & EventContext & SignerIdentity & {
          p_revision: number; p_values: Json; p_style: SignerRow["adopted_style"]; p_actor_member_id: string | null;
        };
        Returns: SigningDraftRow;
      };
      save_signing_adoption_draft: {
        Args: SignerScope & EventContext & SignerIdentity & {
          p_revision: number; p_values: Json; p_style: SignerRow["adopted_style"];
          p_actor_member_id: string | null; p_drawn_adoption: SignerRow["drawn_adoption"];
        };
        Returns: SigningDraftRow;
      };
      valid_signature_style: {
        Args: { p_style: string };
        Returns: boolean;
      };
      valid_drawn_mark: {
        Args: { p_mark: Json; p_width: number; p_height: number };
        Returns: boolean;
      };
      valid_drawn_adoption: {
        Args: { p_adoption: Json };
        Returns: boolean;
      };
      finish_signing: {
        Args: SignerScope & EventContext & SignerIdentity & {
          p_revision: number; p_values: Json; p_finish_download_token_hash: string; p_actor_member_id: string | null;
        };
        Returns: { signed_at: string; needs_completion: boolean }[];
      };
      finish_signing_with_identity: {
        Args: SignerScope & EventContext & SignerIdentity & {
          p_revision: number; p_values: Json; p_finish_download_token_hash: string;
          p_drawn_signer_name: string | null; p_actor_member_id: string | null;
          p_signed_member_name?: string; p_signed_member_email?: string;
        };
        Returns: { signed_at: string; needs_completion: boolean }[];
      };
      read_agreement_events: {
        Args: { p_workspace_id: string; p_agreement_id: string };
        Returns: { events: EventRow[]; member_keys: Record<string, string> };
      };
      finalize_agreement: {
        Args: Omit<SignerScope, "p_signer_id"> & {
          p_sha256: string; p_byte_size: number; p_seal_time_source?: "tsa" | "clock" | null; p_sealed_at?: string | null;
          p_with_certificate?: boolean;
        };
        Returns: AgreementRow;
      };
      claim_agreement_email: {
        Args: OutboxActor & { p_invitations: boolean; p_completion_proof?: boolean; p_closures?: boolean; p_schedules?: boolean; p_usage?: boolean };
        Returns: ClaimedAgreementUpdate[];
      };
      close_agreement: {
        Args: Omit<SignerScope, "p_signer_id"> & EventContext & SignerIdentity & {
          p_kind: "declined" | "voided"; p_signer_id: string | null; p_actor_member_id: string | null;
          p_actor_name: string; p_reason: string;
        };
        Returns: AgreementRow;
      };
      copy_agreement_draft: {
        Args: AgreementActor & EventContext & {
          p_document_id: string; p_reference: string; p_source_document_id?: string | null; p_legacy_signers?: Json;
        };
        Returns: AgreementRow;
      };
      queue_completed_agreement_copy: {
        Args: AgreementActor & EventContext & { p_name: string | null; p_email: string };
        Returns: boolean;
      };
      prepare_agreement_update_email: {
        Args: Omit<SignerScope, "p_signer_id"> & {
          p_receipt_id: string; p_claim_token: string; p_message: Json; p_download_token_hash: string | null;
        };
        Returns: boolean;
      };
      save_agreement_draft: {
        Args: Omit<AgreementActor, "p_agreement_id"> & EventContext & {
          p_agreement_id: string | null;
          p_revision: number | null;
          p_draft: Json;
        };
        Returns: AgreementRow;
      };
      send_agreement: {
        Args: AgreementActor & EventContext & { p_revision: number; p_deliveries: Json };
        Returns: AgreementRow;
      };
      send_scheduled_agreement: {
        Args: AgreementActor & EventContext & {
          p_revision: number; p_deliveries: Json; p_deadline_days: number; p_reminder_days: number;
        };
        Returns: AgreementRow;
      };
      update_agreement_schedule: {
        Args: AgreementActor & { p_deadline_days: number; p_reminder_days: number };
        Returns: undefined;
      };
      correct_agreement_signer: {
        Args: AgreementActor & SignerScope & EventContext & {
          p_identity_version: number; p_name: string; p_email: string; p_display_email: string;
          p_old_name: string; p_old_email: string; p_new_member_id: string | null;
          p_token_hash: string; p_link_seed: string | null; p_message: Json;
        };
        Returns: undefined;
      };
      queue_signer_reminder: {
        Args: AgreementActor & SignerScope & { p_manual: boolean };
        Returns: boolean;
      };
      retry_ordered_invitation: {
        Args: AgreementActor & SignerScope & {
          p_receipt_id: string; p_identity_version: number; p_message: Json; p_token_hash: string; p_link_seed: string | null;
        };
        Returns: boolean;
      };
      run_agreement_schedule: {
        Args: Record<never, never>;
        Returns: { expired: number; reminders: number };
      };
      expire_due_agreement: {
        Args: { p_workspace_id: string; p_agreement_id: string };
        Returns: boolean;
      };
      record_postmark_bounce: {
        Args: { p_provider_message_id: string };
        Returns: AgreementRow | null;
      };
      claim_signing_email: {
        Args: AgreementActor;
        Returns: ClaimedEmail[];
      };
      finish_signing_email: {
        Args: OutboxActor & {
          p_receipt_id: string;
          p_claim_token: string;
          p_result: "sent" | "mailbox" | "retry" | "failed";
          p_provider_message_id: string | null;
          p_failure: string | null;
        };
        Returns: boolean;
      };
      ensure_workspace: {
        Args: { p_clerk_org_id: string; p_created_by?: string | null; p_signup_source?: string | null };
        Returns: WorkspaceRow;
      };
      ensure_workspace_member: {
        Args: { p_workspace_id: string; p_clerk_user_id: string };
        Returns: WorkspaceMemberRow;
      };
      save_member_signature_style: {
        Args: {
          p_workspace_id: string;
          p_clerk_user_id: string;
          p_style: string;
        };
        Returns: WorkspaceMemberRow;
      };
    };
    Enums: {
      [_ in never]: never;
    };
    CompositeTypes: {
      [_ in never]: never;
    };
  };
};
