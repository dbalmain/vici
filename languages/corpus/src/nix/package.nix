{ lib, stdenv, fetchFromGitHub, cmake, pkg-config, openssl ? null }:

stdenv.mkDerivation rec {
  pname = "widgets";
  version = "1.4.0";

  src = fetchFromGitHub {
    owner = "example";
    repo = pname;
    rev = "v${version}";
    hash = "sha256-AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=";
  };

  nativeBuildInputs = [ cmake pkg-config ];
  buildInputs = lib.optional (openssl != null) openssl;

  cmakeFlags = [ "-DWIDGETS_TESTS=OFF" ];
  doCheck = false;

  meta = with lib; {
    description = "A widget library";
    license = licenses.mit;
    platforms = platforms.unix;
    maintainers = [ ];
  };
}
