-- Accounts created before 0001 ran have no public.users row, because the
-- sign-up trigger did not exist yet. Without it every user-owned insert fails
-- its foreign key. Safe to run on any database: it only adds what is missing.
insert into public.users (id, email)
select u.id, coalesce(u.email, '')
from auth.users u
on conflict (id) do nothing;

insert into public.job_preferences (user_id)
select u.id
from public.users u
on conflict (user_id) do nothing;
