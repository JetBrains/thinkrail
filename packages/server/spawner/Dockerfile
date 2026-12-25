# The image a gateway's container spawner runs one person's host in (packages/server/src/spawner/SPEC.md).
#   docker build --build-arg THINKRAIL_VERSION=<the gateway's version> -t thinkrail-host:<version> packages/server/spawner
FROM node:22-bookworm-slim

ARG THINKRAIL_VERSION
ARG THINKRAIL_REPO=JetBrains/thinkrail

RUN apt-get update \
	&& apt-get install --yes --no-install-recommends \
		bash build-essential ca-certificates curl file git jq less openssh-client pkg-config procps \
		python3 python3-pip python3-venv ripgrep unzip xz-utils zip \
	&& rm -rf /var/lib/apt/lists/*

RUN usermod --login thinkrail --home /home/thinkrail --move-home node \
	&& groupmod --new-name thinkrail node \
	&& test "$(id -u thinkrail):$(id -g thinkrail)" = "1000:1000"

RUN printf '%s' "$THINKRAIL_VERSION" | grep -Eqx '[0-9]+\.[0-9]+\.[0-9]+(-nightly\.[0-9]+)?' \
		|| { echo "--build-arg THINKRAIL_VERSION=<X.Y.Z> (the gateway's) is required" >&2; exit 1; }; \
	case "$THINKRAIL_VERSION" in *-nightly.*) channel=nightly ;; *) channel=stable ;; esac; \
	curl -fsSL "https://raw.githubusercontent.com/${THINKRAIL_REPO}/v${THINKRAIL_VERSION}/install.sh" \
			--output /tmp/install.sh \
		&& HOME=/root bash /tmp/install.sh --channel "$channel" --version "$THINKRAIL_VERSION" \
			--prefix /opt/thinkrail --no-modify-path \
		&& rm /tmp/install.sh

ENV HOME=/home/thinkrail PATH=/opt/thinkrail/bin:$PATH
USER 1000:1000
WORKDIR /home/thinkrail
ENTRYPOINT ["/opt/thinkrail/bin/thinkrail"]
CMD ["serve", "--socket", "/run/thinkrail/host.sock"]
