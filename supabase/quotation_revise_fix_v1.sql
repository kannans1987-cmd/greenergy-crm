-- Fix: "Revise" failed with "function uuid_generate_v4() does not exist".
-- quotation_guard() runs with search_path = public, but on Supabase the uuid-ossp
-- functions live in the "extensions" schema. Use the built-in gen_random_uuid().
do $$
declare d text;
begin
  select pg_get_functiondef('public.quotation_guard()'::regprocedure) into d;
  if position('uuid_generate_v4()' in d) > 0 then
    execute replace(d, 'uuid_generate_v4()', 'gen_random_uuid()');
  end if;
end $$;
