// Declare the iOS platform explicitly so the CLI registers this Swift package
// for both TurboModule code generation and SwiftPM autolinking.
module.exports = {
  dependencies: {
    '@appactor/react-native': { platforms: { ios: {} } },
  },
};
