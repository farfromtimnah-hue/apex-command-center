-- Salesperson handover: who runs a project whose sale stays with the person who closed it.
-- Apply BEFORE deploying the Worker (salesperson lists read this column).
ALTER TABLE gm_jobs ADD COLUMN run_by TEXT;
