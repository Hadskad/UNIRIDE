const { completeUserProfile } = require("./src/completeUserProfile");
const { emailSignupStatus } = require("./src/emailSignupAdmission");
const { queueWalletIntegrityVerification } = require("./src/queueWalletIntegrityVerification");
const { syncUserClaims } = require("./src/syncUserClaims");
const {
  approveDriverAccountCreationRequest,
  listDriverAccountCreationRequests,
  submitDriverAccountCreationRequest,
} = require("./src/driverAccountCreationRequests");
const {
  completeDriverRegistration,
  completeEmailDriverRegistration,
  listDriverRegistrations,
} = require("./src/driverRegistration");
const {
  cancelUnprovisionedDriverSignup,
  prepareDriverPasswordRecovery,
  prepareDriverPhoneAuth,
  resumeDriverPhoneSignup,
} = require("./src/driverPhoneAuth");
const {
  cancelUnprovisionedUserSignup,
  completeUserPhoneRegistration,
  prepareUserPasswordRecovery,
  prepareUserPhoneAuth,
  resumeUserPhoneSignup,
} = require("./src/userPhoneAuth");

exports.completeUserProfile = completeUserProfile;
exports.emailSignupStatus = emailSignupStatus;
exports.queueWalletIntegrityVerification = queueWalletIntegrityVerification;
exports.syncUserClaims = syncUserClaims;
exports.submitDriverAccountCreationRequest = submitDriverAccountCreationRequest;
// Transitional tombstone: overwrites any previously deployed approval callable
// so old admin builds cannot approve accounts during the rollout.
exports.approveDriverAccountCreationRequest = approveDriverAccountCreationRequest;
exports.listDriverAccountCreationRequests = listDriverAccountCreationRequests;
exports.completeDriverRegistration = completeDriverRegistration;
exports.completeEmailDriverRegistration = completeEmailDriverRegistration;
exports.listDriverRegistrations = listDriverRegistrations;
exports.prepareDriverPhoneAuth = prepareDriverPhoneAuth;
exports.prepareDriverPasswordRecovery = prepareDriverPasswordRecovery;
exports.resumeDriverPhoneSignup = resumeDriverPhoneSignup;
exports.cancelUnprovisionedDriverSignup = cancelUnprovisionedDriverSignup;
exports.prepareUserPhoneAuth = prepareUserPhoneAuth;
exports.prepareUserPasswordRecovery = prepareUserPasswordRecovery;
exports.resumeUserPhoneSignup = resumeUserPhoneSignup;
exports.completeUserPhoneRegistration = completeUserPhoneRegistration;
exports.cancelUnprovisionedUserSignup = cancelUnprovisionedUserSignup;
