-- The app enforces its 18 MB upload limit before accepting a document. Storage
-- also receives PDFs rendered with sender values and historical document copies.
update storage.buckets set file_size_limit = 25000000 where id = 'agreement-documents';
