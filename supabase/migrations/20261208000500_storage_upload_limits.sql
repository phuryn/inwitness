update storage.buckets set file_size_limit = 18000000 where id = 'agreement-documents';

-- Sealing and combining PDFs can produce files larger than an accepted upload.
-- Only the server writes generated proofs to this private bucket.
insert into storage.buckets (id, name, public, allowed_mime_types)
values ('agreement-proofs', 'agreement-proofs', false, array['application/pdf']);

create function public.stale_upload_objects()
returns setof text language sql stable security definer set search_path = '' as $$
  with candidates as (
    select o.name, o.created_at, path.parts[1]::uuid as workspace_id,
           path.parts[2] is not null as library, path.parts[3]::uuid as version_id,
           path.parts[4] = 'incoming' as incoming
      from storage.objects o
     cross join lateral (select regexp_match(o.name,
       '^([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})/(?:(library)/)?([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})/(incoming|frozen|original)\.(pdf|docx?)$'
     ) as parts) path
     where o.bucket_id = 'agreement-documents' and o.created_at < now() - interval '24 hours'
       and path.parts is not null
  )
  select c.name from candidates c
   where c.incoming
      or case when c.library then
        not exists (select 1 from public.library_documents d
          where d.workspace_id = c.workspace_id and d.version_id = c.version_id)
        and not exists (select 1 from public.templates t
          where t.workspace_id = c.workspace_id and t.id = c.version_id)
      else not exists (select 1 from public.documents d
        where d.workspace_id = c.workspace_id and d.id = c.version_id)
      end
   order by c.created_at, c.name
   limit 100;
$$;
revoke all on function public.stale_upload_objects() from public, anon, authenticated;
grant execute on function public.stale_upload_objects() to service_role;
