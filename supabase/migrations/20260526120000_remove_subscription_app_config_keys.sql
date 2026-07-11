delete from public.app_config
 where key in (
  'free_completed_rides_limit',
  'billing_monthly_amount_naira',
  'flutterwave_payment_plan_id'
);
