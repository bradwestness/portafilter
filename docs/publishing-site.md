# Publish the Portafilter site

[The workflow](https://github.com/bradwestness/portafilter/blob/main/.github/workflows/publish-site.yml) publishes the static
[site directory](https://github.com/bradwestness/portafilter/tree/main/site) from `main` through GitHub Actions. It also
supports a manual run. The custom domain is set in GitHub Pages settings.

## First deployment

With an authenticated GitHub CLI, create the public repository and push the
reviewed bootstrap branch to its initial `main`. If the repository already
exists, connect the local checkout to it and use the existing branch workflow.

```sh
gh repo create bradwestness/portafilter --public --source=. --remote=origin \
  --description 'A VerifiedMark verifier for TypeScript and JavaScript' \
  --homepage https://portafilter.westness.cc
git push -u origin HEAD:main

gh api --method POST repos/bradwestness/portafilter/pages \
  -f build_type=workflow
gh api --method PUT repos/bradwestness/portafilter/pages \
  -f cname=portafilter.westness.cc
gh workflow run publish-site.yml --repo bradwestness/portafilter --ref main
```

Check the deployment in Actions and the certificate in Pages settings. Enable
HTTPS enforcement when GitHub reports an approved certificate.

- [Custom workflow setup](https://docs.github.com/en/pages/getting-started-with-github-pages/using-custom-workflows-with-github-pages)
- [Custom domains](https://docs.github.com/en/pages/configuring-a-custom-domain-for-your-github-pages-site/managing-a-custom-domain-for-your-github-pages-site)

## Homepage photograph

The [portafilter photograph](https://github.com/bradwestness/portafilter/blob/main/site/assets/portafilter.webp) was generated with
the built-in ImageGen tool and encoded as WebP for the site.

> Photorealistic editorial coffee product photograph for the right side of a modern independent coffee shop menu website. Vertical 4:5 composition, with a vintage stainless steel espresso-machine portafilter filled with finely tamped espresso grounds, matte dark walnut handle going diagonally toward the lower-right, resting on dark espresso-brown cafe counter. Place the round basket in the middle and keep the entire important silhouette inside the center 75% of the canvas. Subtle scattered espresso fines, a soft reflected warm amber highlight, gorgeously tactile details, side-lit like high-end independent café magazine photography. Deep brown with highlights of aged copper and cream, no people, no cups, no letters, no printed graphics, no logos, no watermarks. Strong simple framing readable at small scale.
