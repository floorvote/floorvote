-- Operator-managed. NULL preserves unrestricted session coverage.
ALTER TABLE tenants ADD COLUMN coverage_start_year INTEGER
  CHECK (coverage_start_year IS NULL OR
    (typeof(coverage_start_year) = 'integer' AND coverage_start_year BETWEEN 1000 AND 9999));
