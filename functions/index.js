const { completeUserProfile } = require("./src/completeUserProfile");
const { syncUserClaims } = require("./src/syncUserClaims");
const {
  approveDriverAccountCreationRequest,
  listDriverAccountCreationRequests,
  submitDriverAccountCreationRequest,
} = require("./src/driverAccountCreationRequests");

exports.completeUserProfile = completeUserProfile;
exports.syncUserClaims = syncUserClaims;
exports.submitDriverAccountCreationRequest = submitDriverAccountCreationRequest;
exports.listDriverAccountCreationRequests = listDriverAccountCreationRequests;
exports.approveDriverAccountCreationRequest = approveDriverAccountCreationRequest;
