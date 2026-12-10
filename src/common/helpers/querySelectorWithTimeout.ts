interface GetElementBySelectorWithTimeoutOptions<TAll extends boolean> {
  /** @description Аналогично первому параметру для функции: document.querySelector.*/
  selectors: string;
  /**
   * @description Если за указанное время элемент не будет найден - вернётся null.
   * 0 означает ожидание без ограничения по времени (до появления элемента или abort).
   */
  timeout?: number;
  /** @description элемент, мутации которого будут отслеживаться. По умолчанию - documentElement. */
  element?: HTMLElement;
  /** @description Получить все элементы? */
  all?: TAll;
  /** @description Для прерывания ожидания с помощью AbortController. */
  signal?: AbortSignal;
}

/** @description Получает элемент за указанный timeout с помощью наблюдения за мутациями в указанном элементе. */
export function querySelectorWithTimeout<
  T extends Element = HTMLElement,
  TAll extends boolean = false,
>(
  options: GetElementBySelectorWithTimeoutOptions<TAll>,
): Promise<(typeof options.all extends true ? NodeListOf<T> : T) | undefined> {
  const {selectors, timeout = 2000, all = false as TAll, signal} = options;
  const element = options.element ?? document.documentElement;

  // условный тип по all нельзя вывести из значения внутри тела, поэтому внутри - честный union, наружу - сужение
  type Result = (typeof options.all extends true ? NodeListOf<T> : T) | undefined;

  const getResult = (): T | NodeListOf<T> | undefined => {
    if (all) {
      const result = element.querySelectorAll<T>(selectors);
      return result.length > 0 ? result : undefined;
    }

    return element.querySelector<T>(selectors) ?? undefined;
  };

  return new Promise<Result>((resolve, reject) => {
    const result = getResult();
    if (result) {
      resolve(result as Result);
      return;
    }

    const observer = new MutationObserver((_, observer) => {
      if (signal?.aborted) {
        observer.disconnect();
        reject(signal.reason);
        return;
      }

      const result = getResult();
      if (result) {
        observer.disconnect();
        resolve(result as Result);
      }
    });

    // наблюдаем за переданным элементом, как обещает опция element (по умолчанию documentElement)
    observer.observe(element, {
      childList: true,
      subtree: true,
    });

    // abort должен гасить ожидание и без мутаций в DOM - сейчас он проверяется только в колбэках
    signal?.addEventListener('abort', () => {
      observer.disconnect();
      reject(signal.reason);
    }, {once: true});

    if (timeout !== 0) {
      setTimeout(() => {
        if (signal?.aborted) {
          observer.disconnect();
          reject(signal.reason);
          return;
        }

        observer.disconnect();
        resolve(getResult() as Result);
      }, timeout);
    }
  });
}
