import * as React from 'react';
import { createRoot, Root } from 'react-dom/client';
import { IntlProvider } from 'react-intl';
import { Version } from '@microsoft/sp-core-library';
import { IPropertyPaneConfiguration } from '@microsoft/sp-property-pane';
import { BaseClientSideWebPart } from '@microsoft/sp-webpart-base';
import { PropertyFieldMultiSelect } from '@pnp/spfx-property-controls';

import * as strings from 'MyApprovalsWebPartStrings';
import MyApprovals from './components/MyApprovals';
import HttpClientService from './services/HttpClientService';

export interface IMyApprovalsWebPartProps {
  title: string;
  environments: string[] | null;
}

export default class MyApprovalsWebPart extends BaseClientSideWebPart<IMyApprovalsWebPartProps> {

  private httpService!: HttpClientService;
  private environments!: string[];
  private root?: Root;

  public render(): void {
    const element = (
      <MyApprovals
        httpService={this.httpService}
        displayMode={this.displayMode}
        environments={this.properties.environments || []}
        title={this.properties.title}
        setTitle={(value: string) => {
          this.properties.title = value;
        }}
      />
    );
    if (!this.root) {
      this.root = createRoot(this.domElement);
    }
    this.root.render(
      <IntlProvider locale={navigator.languages[0].substring(0, 2)}>
        {element}
      </IntlProvider>
    );
  }

  protected async onInit(): Promise<void> {
    this.httpService = await HttpClientService.create(this.context);
    this.environments = await this.httpService
      .getEnvironments()
      .then((values) => values.map((value) => value.name));
    if (!this.properties.environments) {
      this.properties.environments = this.environments;
    }
  }

  protected onDispose(): void {
    this.root?.unmount();
  }

  protected get dataVersion(): Version {
    return Version.parse('1.1');
  }

  protected getPropertyPaneConfiguration(): IPropertyPaneConfiguration {
    return {
      pages: [
        {
          header: {
            description: strings.PropertyPaneDescription
          },
          groups: [
            {
              groupFields: [
                PropertyFieldMultiSelect(
                  'environments',
                  {
                    key: 'environments',
                    label: strings.EnvironmentLabel,
                    options: this.environments.map((value) => ({
                      key: value,
                      text: value
                    })),
                    selectedKeys: this.properties.environments || []
                  }
                )
              ]
            }
          ]
        }
      ]
    };
  }
}
