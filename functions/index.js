const { completeUserProfile } = require("./src/completeUserProfile");
const { syncUserClaims } = require("./src/syncUserClaims");
const {
  approveDriverAccountCreationRequest,
  listDriverAccountCreationRequests,
  submitDriverAccountCreationRequest,
} = require("./src/driverAccountCreationRequests");
const {
  completeDriverRegistration,
  listDriverRegistrations,
  reconcileDriverIdentity,
} = require("./src/driverRegistration");

exports.completeUserProfile = completeUserProfile;
exports.syncUserClaims = syncUserClaims;
exports.submitDriverAccountCreationRequest = submitDriverAccountCreationRequest;
// Transitional tombstone: overwrites any previously deployed approval callable
// so old admin builds cannot approve accounts during the rollout.
exports.approveDriverAccountCreationRequest = approveDriverAccountCreationRequest;
exports.listDriverAccountCreationRequests = listDriverAccountCreationRequests;
exports.completeDriverRegistration = completeDriverRegistration;
exports.listDriverRegistrations = listDriverRegistrations;
exports.reconcileDriverIdentity = reconcileDriverIdentity;
