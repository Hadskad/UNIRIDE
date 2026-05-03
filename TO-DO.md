


flutter run --release --dart-define=UNIRIDE_API_BASE_URL=https://uniride-backend-uoad.onrender.com

flutter build appbundle --release --dart-define=UNIRIDE_API_BASE_URL=https://uniride-backend-uoad.onrender.com




Upadating or adding price fare:

insert into public.route_fares (
  pickup_id,
  destination_id,
  base_fare_naira,
  active,
  updated_at
) values
  ('park', 'post_graduate', 800, true, extract(epoch from now())::bigint * 1000),
  ('complex', 'gate_5', 600, true, extract(epoch from now())::bigint * 1000),
  ('complex', 'gate_4', 1000, true, extract(epoch from now())::bigint * 1000),
  ('complex', 'aisha_hall', 600, true, extract(epoch from now())::bigint * 1000),
  ('complex', 'aisha_buhari', 500, true, extract(epoch from now())::bigint * 1000),
  ('complex', 'new_male_b', 500, true, extract(epoch from now())::bigint * 1000),
  ('complex', 'new_male_a', 600, true, extract(epoch from now())::bigint * 1000),
  
on conflict (pickup_id, destination_id) do update set
  base_fare_naira = excluded.base_fare_naira,
  active = excluded.active,
  updated_at = excluded.updated_at;



Setting locations example:

insert into public.managed_locations (
  id, name, lat, lng, enabled, pickup_enabled, destination_enabled, sort_order, updated_at
) values (
  'unimaidguesthouse',
  'Unimaid Guest House',
11.802627630658266,
  13.193096266994033,
  true,
  true,
  true,
  34,
  extract(epoch from now())::bigint * 1000
);


Updating location example: 

update public.managed_locations
set
  name = 'Central Mosque',
  sort_order = 130,
  updated_at = extract(epoch from now())::bigint * 1000
where id = 'central_mosque';


Delete location: 

delete from public.managed_locations
where id = 'park';







.\node_modules\.bin\supabase.cmd start
.\node_modules\.bin\supabase.cmd db reset --local
.\node_modules\.bin\supabase.cmd test db --local


.\node_modules\.bin\supabase.cmd stop




 STUDENT JWT

eyJhbGciOiJSUzI1NiIsImtpZCI6IjJiMzZhYjQxYTczOTJlMTRlNjM1ZmRlM2M2YWYwOWZlYmFhM2YyZDYiLCJ0eXAiOiJKV1QifQ.eyJyb2xlIjoiYXV0aGVudGljYXRlZCIsImFwcF9yb2xlIjoic3R1ZGVudCIsImlzcyI6Imh0dHBzOi8vc2VjdXJldG9rZW4uZ29vZ2xlLmNvbS91bmlyaWRlLXN0YWdpbmciLCJhdWQiOiJ1bmlyaWRlLXN0YWdpbmciLCJhdXRoX3RpbWUiOjE3Nzc4MDY5NjgsInVzZXJfaWQiOiJ5ckc2b1FrdFg5VFN3VzhuZTJlUmZ2bDg5TUUyIiwic3ViIjoieXJHNm9Ra3RYOVRTd1c4bmUyZVJmdmw4OU1FMiIsImlhdCI6MTc3NzgwNjk2OCwiZXhwIjoxNzc3ODEwNTY4LCJlbWFpbCI6ImhhZGlkM0BnbWFpbC5jb20iLCJlbWFpbF92ZXJpZmllZCI6ZmFsc2UsImZpcmViYXNlIjp7ImlkZW50aXRpZXMiOnsiZW1haWwiOlsiaGFkaWQzQGdtYWlsLmNvbSJdfSwic2lnbl9pbl9wcm92aWRlciI6InBhc3N3b3JkIn19.uFmabvXPcpMd08rgv-e4T3GbEI6lCIjmVbNn-zv1s4qvCZdSs3Cq28bJsVBPTtFY5o0Umwg4LVCgD7JHj9kvtrNdJgmUs5ZBhA3AAJXInb2Lutbka8Cv07t8Qpp0-wYhaaaLUF8atHfJrgAbGn1dbh6msfvjF1HOljM_Ft8Izeo2-aCZAOoFtQ4LpblYnvXUf_tO4WQQpRkiF9zdIGmkIj_jsiFiHWuQoW473Hqfz58rIh1Pgz5ZzDs9E4DIHYgpjS1oez7YjJ54c4br5ClDU6jHmb8WgYmXWPxhjaXqn7QJ5qGtWGCuO8STYlvtJzpjrXDct89C9kFxGJSXk8sqvw


DRIVER JWT
eyJhbGciOiJSUzI1NiIsImtpZCI6IjJiMzZhYjQxYTczOTJlMTRlNjM1ZmRlM2M2YWYwOWZlYmFhM2YyZDYiLCJ0eXAiOiJKV1QifQ.eyJyb2xlIjoiYXV0aGVudGljYXRlZCIsImFwcF9yb2xlIjoicmlkZXIiLCJpc3MiOiJodHRwczovL3NlY3VyZXRva2VuLmdvb2dsZS5jb20vdW5pcmlkZS1zdGFnaW5nIiwiYXVkIjoidW5pcmlkZS1zdGFnaW5nIiwiYXV0aF90aW1lIjoxNzc3ODA3MDE0LCJ1c2VyX2lkIjoiUVROT091czBMVGZ4RW5ET1dWQnNPNTJzQjAwMyIsInN1YiI6IlFUTk9PdXMwTFRmeEVuRE9XVkJzTzUyc0IwMDMiLCJpYXQiOjE3Nzc4MDcwMTQsImV4cCI6MTc3NzgxMDYxNCwiZW1haWwiOiJkcml2ZXJAZ21haWwuY29tIiwiZW1haWxfdmVyaWZpZWQiOmZhbHNlLCJmaXJlYmFzZSI6eyJpZGVudGl0aWVzIjp7ImVtYWlsIjpbImRyaXZlckBnbWFpbC5jb20iXX0sInNpZ25faW5fcHJvdmlkZXIiOiJwYXNzd29yZCJ9fQ.Vk5474mTWJMOfrxIvhih4JR5z1eZ8SoqMP4I3n-g7fnLmc9WvXZ3WfXQRWxyj7b39_YUokzvstJfy8zChJKtRj2ImWRHDCMswWPUihAflzLm89rwsKyvRUkhSD3fA1MB4qVpoh1eQjvpAUMs6jj_eICvUDInsgcjc7t6va5u95ZeJIrKi0C0BN8r-O_vFz-Q2HG0hHzZ0Dw8zy-KAzkwBD45z92MskXzY0ayjei3sQbirK616HemLTFAZAfjzYEtK6kUDybw329ozvWumvUurYpI254LjKDPWiHK4qCCyNe1_BgNh-wgSCgCeZ_BesojJj737at7cLNrkBCpMReQHA




const { createClient } = require("@supabase/supabase-js")

const supabase = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_PUBLISHABLE_KEY, {
  auth: {
    persistSession: false,
    autoRefreshToken: false,
    detectSessionInUrl: false,
  },
})

await supabase.realtime.setAuth(process.env.FIREBASE_JWT)

const channel = supabase.channel(process.env.RT_TOPIC, {
  config: { private: true },
})




$env:SUPABASE_URL="https://yzpqfwrjnhojxowqpyko.supabase.co"
$env:SUPABASE_PUBLISHABLE_KEY="sb_publishable_SVQ8ZdV0yCH2TTZIOZtBtg_vIWl3jbL"
$env:FIREBASE_JWT="eyJhbGciOiJSUzI1NiIsImtpZCI6IjJiMzZhYjQxYTczOTJlMTRlNjM1ZmRlM2M2YWYwOWZlYmFhM2YyZDYiLCJ0eXAiOiJKV1QifQ.eyJyb2xlIjoiYXV0aGVudGljYXRlZCIsImFwcF9yb2xlIjoicmlkZXIiLCJpc3MiOiJodHRwczovL3NlY3VyZXRva2VuLmdvb2dsZS5jb20vdW5pcmlkZS1zdGFnaW5nIiwiYXVkIjoidW5pcmlkZS1zdGFnaW5nIiwiYXV0aF90aW1lIjoxNzc3ODA3MDE0LCJ1c2VyX2lkIjoiUVROT091czBMVGZ4RW5ET1dWQnNPNTJzQjAwMyIsInN1YiI6IlFUTk9PdXMwTFRmeEVuRE9XVkJzTzUyc0IwMDMiLCJpYXQiOjE3Nzc4MDcwMTQsImV4cCI6MTc3NzgxMDYxNCwiZW1haWwiOiJkcml2ZXJAZ21haWwuY29tIiwiZW1haWxfdmVyaWZpZWQiOmZhbHNlLCJmaXJlYmFzZSI6eyJpZGVudGl0aWVzIjp7ImVtYWlsIjpbImRyaXZlckBnbWFpbC5jb20iXX0sInNpZ25faW5fcHJvdmlkZXIiOiJwYXNzd29yZCJ9fQ.Vk5474mTWJMOfrxIvhih4JR5z1eZ8SoqMP4I3n-g7fnLmc9WvXZ3WfXQRWxyj7b39_YUokzvstJfy8zChJKtRj2ImWRHDCMswWPUihAflzLm89rwsKyvRUkhSD3fA1MB4qVpoh1eQjvpAUMs6jj_eICvUDInsgcjc7t6va5u95ZeJIrKi0C0BN8r-O_vFz-Q2HG0hHzZ0Dw8zy-KAzkwBD45z92MskXzY0ayjei3sQbirK616HemLTFAZAfjzYEtK6kUDybw329ozvWumvUurYpI254LjKDPWiHK4qCCyNe1_BgNh-wgSCgCeZ_BesojJj737at7cLNrkBCpMReQHA"
$env:RT_TOPIC="driver:QTNOOus0LTfxEnDOWVBsO52sB003:offers"

@'
const { createClient } = require("@supabase/supabase-js")

async function main() {
  const supabase = createClient(
    process.env.SUPABASE_URL,
    process.env.SUPABASE_PUBLISHABLE_KEY,
    {
      auth: {
        persistSession: false,
        autoRefreshToken: false,
        detectSessionInUrl: false,
      },
    }
  )

  await supabase.realtime.setAuth(process.env.FIREBASE_JWT)

  const channel = supabase.channel(process.env.RT_TOPIC, {
    config: { private: true },
  })

  let finished = false

  async function finish(code) {
    if (finished) return
    finished = true
    try { await supabase.removeChannel(channel) } catch {}
    process.exit(code)
  }

  channel.subscribe((status, err) => {
    console.log("subscribe_status", status)
    if (err) console.log("subscribe_error", JSON.stringify(err))

    if (status === "SUBSCRIBED") {
      finish(0)
    }

    if (status === "CHANNEL_ERROR" || status === "TIMED_OUT" || status === "CLOSED") {
      finish(1)
    }
  })

  setTimeout(() => finish(3), 15000)
}

main().catch((err) => {
  console.error(err)
  process.exit(2)
})
'@ | node -


