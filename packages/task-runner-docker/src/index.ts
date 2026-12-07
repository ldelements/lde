import process from 'node:process';
import { ChildTasks, TaskRunner } from '@lde/task-runner';
import Docker, { Container, ContainerCreateOptions } from 'dockerode';

/**
 * When to pull a {@link DockerTaskRunnerOptions.image} before starting a task,
 * after Docker’s own `--pull` values.
 */
export type PullPolicy = 'always' | 'missing' | 'never';

const pullPolicies: readonly PullPolicy[] = ['always', 'missing', 'never'];

export interface DockerTaskRunnerOptions {
  image: string;
  /**
   * When to pull `image` before starting a task:
   * - `'always'`: on every run, so the container runs the newest image of its
   *   tag.
   * - `'missing'`: only when the image is not available locally, so an image
   *   built locally runs as it is.
   * - `'never'`: not at all; starting a task fails when the image is not
   *   available locally.
   * @default 'always'
   */
  pullPolicy?: PullPolicy;
  /**
   * Name for the container. Other containers on a `network` address it by this
   * name, so it belongs to one container at a time: a runner that has it runs
   * one task at a time, and rejects a second while the first is still going.
   * Leave it unset to run tasks alongside each other, and Docker names each
   * container itself.
   */
  containerName?: string;
  /** Publish this container port to the same port on the host. */
  port?: number;
  mountDir?: string;
  /**
   * Docker network to attach the container to. On a user-defined network,
   * other containers reach it by its `containerName` as hostname, so
   * publishing a host `port` becomes unnecessary.
   */
  network?: string;
  docker?: Docker;
}

export class DockerTaskRunner implements TaskRunner<Container> {
  private readonly options;
  /**
   * What holds {@link DockerTaskRunnerOptions.containerName}: the container
   * running under it, or `'starting'` while one is being created, so a second
   * task cannot take the name out from under one that is still running.
   *
   * Claimed before the first await in {@link run}, because two calls that
   * overlap would otherwise both find it free.
   */
  private nameHolder?: Container | 'starting';
  /** The containers still going, stopped when this process is told to stop. */
  private childTasks = new ChildTasks<Container>((task) => this.stop(task));

  constructor(options: DockerTaskRunnerOptions) {
    // A value from untyped config, such as Kubernetes’ ‘IfNotPresent’, would
    // otherwise pull on every run without a word.
    if (
      options.pullPolicy !== undefined &&
      !pullPolicies.includes(options.pullPolicy)
    ) {
      throw new Error(
        `Unknown pullPolicy ‘${options.pullPolicy}’; use one of ${pullPolicies.map((policy) => `‘${policy}’`).join(', ')}.`,
      );
    }
    this.options = {
      docker: new Docker(),
      ...options,
    };
  }

  async wait(task: Container): Promise<string> {
    // Only once the container has exited: a wait() that fails for a reason of
    // its own – a dropped connection, say – leaves it running, and freeing the
    // name would let the next task remove a container still doing its work.
    const result = await task.wait();
    this.forget(task);

    const logs = (
      await task.logs({
        stdout: true,
        stderr: true,
        follow: false,
      })
    ).toString();

    if (result.StatusCode !== 0) {
      throw new Error(
        `Task failed with status code ${result.StatusCode}: ${logs})`,
      );
    }

    return logs;
  }

  async run(command: string): Promise<Container> {
    if (this.options.containerName) {
      if (this.nameHolder !== undefined) {
        throw new Error(
          `A task is already running as ‘${this.options.containerName}’. A runner with a containerName runs one task at a time, because that name is how other containers address it; leave containerName unset to run tasks alongside each other.`,
        );
      }
      // Before anything is awaited, so two overlapping calls cannot both take
      // the name for themselves.
      this.nameHolder = 'starting';
    }
    try {
      return await this.start(command);
    } catch (error) {
      if (this.nameHolder === 'starting') {
        this.nameHolder = undefined;
      }
      throw error;
    }
  }

  /** Creates and starts the container for `command`. */
  private async start(command: string): Promise<Container> {
    // Before removing the earlier container, so a run that cannot get its
    // image leaves that container as it was.
    await this.ensureImage();

    if (this.options.containerName) {
      try {
        // A container of this name left behind by an earlier run: removing it
        // is what makes starting a task again idempotent.
        await this.options.docker
          .getContainer(this.options.containerName)
          .remove({ force: true });
      } catch {
        // Ignore if the container does not exist yet.
      }
    }

    const containerOptions: ContainerCreateOptions = {
      Entrypoint: ['sh', '-c'],
      Image: this.options.image,
      Cmd: [command],
      name: this.options.containerName,
      User: `${process.getuid!()}:${process.getgid!()}`,
    };

    if (this.options.port) {
      containerOptions.ExposedPorts = {
        [`${this.options.port}/tcp`]: {},
      };
      containerOptions.HostConfig = {
        PortBindings: {
          [`${this.options.port}/tcp`]: [
            {
              HostPort: this.options.port.toString(),
            },
          ],
        },
      };
    }

    if (this.options.network) {
      containerOptions.HostConfig = {
        ...containerOptions.HostConfig,
        NetworkMode: this.options.network,
      };
    }

    if (this.options.mountDir) {
      containerOptions.HostConfig = {
        ...containerOptions.HostConfig,
        Binds: [`${this.options.mountDir}:/mount`],
      };
      containerOptions.WorkingDir = '/mount';
    }

    const container =
      await this.options.docker.createContainer(containerOptions);

    await container.start();
    this.childTasks.add(container);
    if (this.options.containerName) {
      this.nameHolder = container;
    }

    return container;
  }

  /**
   * Makes sure the image is there to start a container from, pulling it if
   * {@link DockerTaskRunnerOptions.pullPolicy} asks for it.
   */
  private async ensureImage(): Promise<void> {
    const { docker, image, pullPolicy = 'always' } = this.options;
    if (pullPolicy === 'never') {
      // Fails with a 404 when the image is not available locally.
      await docker.getImage(image).inspect();
      return;
    }
    if (pullPolicy === 'missing') {
      try {
        await docker.getImage(image).inspect();
        return;
      } catch (error) {
        // Only a 404 says the image is missing: any other failure, such as an
        // unreachable daemon, is not a reason to pull.
        if ((error as { statusCode?: number }).statusCode !== 404) {
          throw error;
        }
      }
    }

    const pull = await docker.pull(image);
    const pullError = await new Promise<Error | null>((resolve) =>
      docker.modem.followProgress(pull, resolve),
    );
    if (pullError) {
      throw pullError;
    }
  }

  /**
   * Forgets a task that is no longer running: frees the container name it
   * held, and no longer stops it along with this process.
   */
  private forget(task: Container): void {
    this.childTasks.delete(task);
    if (this.nameHolder === task) {
      this.nameHolder = undefined;
    }
  }

  async stop(task: Container): Promise<string> {
    try {
      await task.stop();
    } catch (error) {
      // 304 says it had already stopped, which is the state being asked for.
      if ((error as { statusCode?: number }).statusCode !== 304) {
        throw error;
      }
    }
    // Only now: a stop that did not happen leaves the container running, and
    // its name is still its own.
    this.forget(task);

    const logs = await task.logs({
      stdout: true,
      stderr: true,
      follow: false,
    });
    return logs.toString();
  }
}
