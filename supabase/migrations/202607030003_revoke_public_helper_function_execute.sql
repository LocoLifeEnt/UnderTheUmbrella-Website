-- Under the Umbrella Core Platform RPC Exposure Hardening
-- Migration: 202607030003_revoke_public_helper_function_execute
-- Scope: Remove anonymous/public RPC execution from RLS helper functions while preserving authenticated RLS evaluation.

revoke execute on function public.current_app_user_id() from public;
revoke execute on function public.has_permission(text) from public;
grant execute on function public.current_app_user_id() to authenticated;
grant execute on function public.has_permission(text) to authenticated;
