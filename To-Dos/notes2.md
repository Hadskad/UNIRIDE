H. Production tests and observability for payment
Add tests for:
- disconnect before the server receives the request;
- disconnect after commit but before the response arrives;
- PAY_DRIVER_FAILED followed by successful status recovery;
- confirmed failed status clearing the local attempt;
- app termination during payment;
- reconnect while a previous check is still running;
- response body that never finishes;
- duplicate taps and simultaneous retries;
- legacy driverId pending attempt versus new paymentCode;
- server closure racing a late payment commit;
- multiple independent pending payments.
Structured logs should include clientRequestId, terminal state, latency, retry count and error category—but never the PIN or complete request body.